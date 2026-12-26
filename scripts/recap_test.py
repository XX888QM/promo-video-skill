import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch


class RecapTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.main = self.root / '技能'
        self.scripts = self.main / 'scripts'
        self.scripts.mkdir(parents=True)
        self.second = self.root / '另一个入口'
        self.second.symlink_to(self.main, target_is_directory=True)
        source = Path(__file__).resolve().parent
        for name in ('recap.py', 'shots.mjs'):
            shutil.copyfile(source / name, self.scripts / name)
        self.history = self.main / '经验记录.md'
        self.history.write_text('# 记录\n\n---\n\n## 旧项目\n\n- 好用的：先看实拍\n')
        (self.main / '参考').mkdir()
        shutil.copyfile(source.parent / '参考/工具与范例.md', self.main / '参考/工具与范例.md')
        self.data = {'项目':'展台短片', '版本':'v1', '关键词':['展车短片'],
                     '经验':[{'做法':'高光只扫一遍', '依据':'片尾车标完整可读'}]}

    def invoke(self, event, data, entry=None):
        return subprocess.run([sys.executable, '-B', (entry or self.main) / 'scripts/recap.py', event],
                              input=json.dumps(data, ensure_ascii=False), text=True,
                              capture_output=True, timeout=25)

    def brief(self, query):
        return subprocess.check_output(['node', self.second / 'scripts/shots.mjs', '--brief', query], text=True)

    def test_reuse(self):
        self.history.chmod(0o640)
        first = self.history.read_bytes()
        self.assertIn('无新增', self.invoke('finish', dict(self.data, 经验=[])).stdout)
        self.assertIn('无新增', self.invoke('finish', dict(self.data, 经验=[{'做法':'先看实拍。', '依据':'已复看'}])).stdout)
        self.assertEqual(self.history.read_bytes(), first)
        self.assertIn('新增 1', self.invoke('finish', self.data).stdout)
        self.assertEqual(self.history.stat().st_mode & 0o777, 0o640)
        state = self.history.read_bytes()
        self.data['经验'][0]['做法'] = '高光 只扫一遍。'
        self.assertIn('无新增', self.invoke('finish', dict(self.data, 版本='v2'), self.second).stdout)
        self.assertEqual(self.history.read_bytes(), state)
        self.assertTrue(self.history.read_text().endswith('## 旧项目\n\n- 好用的：先看实拍\n'))

    def test_feedback(self):
        change = {'改前':'车灯太亮','改后':'降低高光','复核':'片尾纹理正常'}
        data = dict(self.data, 返修=[change])
        self.assertIn('新增 2', self.invoke('finish', data).stdout)
        self.assertIn('[复盘]', self.brief('展车短片'))
        self.assertNotIn('[已认可标杆]', self.brief('展台短片'))
        data['标杆'] = {'明确认可': True, '范围':'仅片尾灯光'}
        self.assertNotEqual(self.invoke('finish', data).returncode, 0)
        self.assertIn('已更新标杆', self.invoke('feedback', data, self.second).stdout)
        self.assertIn('无新增', self.invoke('feedback', data).stdout)
        self.assertIn('[已认可标杆] 展台短片 v1 仅片尾灯光', self.brief('展车短片'))
        self.assertEqual(self.history.read_text().count('## 复盘 ·'), 1)
        self.assertEqual(self.history.read_text().count('车灯太亮'), 1)
        data['标杆']['范围'] = '旁白'
        self.assertIn('已更新标杆', self.invoke('feedback', data).stdout)
        data['标杆']['明确认可'] = False
        data['标杆']['范围'] = '开头'
        self.assertNotEqual(self.invoke('feedback', data).returncode, 0)
        data['标杆']['范围'] = '仅片尾灯光。'
        self.assertIn('已更新标杆', self.invoke('feedback', data).stdout)
        self.assertIn('无新增', self.invoke('feedback', data).stdout)
        self.assertIn('[已认可标杆] 展台短片 v1 旁白', self.brief('展台短片'))
        data['标杆']['范围'] = '旁白'
        self.assertIn('已更新标杆', self.invoke('feedback', data).stdout)
        self.assertNotIn('[已认可标杆]', self.brief('展台短片'))

    def test_distinct_titles(self):
        self.assertIn('新增 1', self.invoke('finish', self.data).stdout)
        approval = dict(self.data, 项目='展台 短片', 标杆={'明确认可':True, '范围':'开场'})
        self.assertIn('已更新标杆', self.invoke('feedback', approval).stdout)
        self.assertEqual(self.history.read_text().count('## 复盘 ·'), 2)
        self.assertIn('[已认可标杆] 展台 短片 v1 开场', self.brief('展台短片'))
        self.assertNotIn('[已认可标杆] 展台短片 v1', self.brief('展台短片'))

    def test_version(self):
        for version in ('v1','v2','v3','v4','v10'):
            payload = dict(self.data, 版本=version, 标杆={'明确认可':True, '范围':'灯光'})
            self.assertEqual(self.invoke('feedback', payload).returncode, 0)
        one = self.brief('展台短片 v1')
        self.assertIn('展台短片 v1 灯光', one)
        self.assertNotIn('展台短片 v10', one)
        self.assertEqual(one, self.brief('展台短片  v1'))
        self.assertNotIn('[已认可标杆]', self.brief('展台短片 v0'))
        self.assertIn('未找到指定版本', self.brief('展台短片 · 试验版'))
        payload = dict(self.data, 标杆={'明确认可':False, '范围':'灯光'})
        self.assertEqual(self.invoke('feedback', payload).returncode, 0)
        self.assertNotIn('[已认可标杆]', self.brief('展台短片 · v1'))
        self.assertIn('[已认可标杆]', self.brief('展台短片 v10'))

    def test_invalid(self):
        before = self.history.read_bytes()
        for value in ('', '甲\n## 测试', 'https://example.invalid', 'key@example.invalid', '123456789', '客户姓名', 'a|b', '项目API_KEY:example', '令牌token=EXAMPLE', '123.4567.8901', '陕A·12345'):
            result = self.invoke('finish', dict(self.data, 版本=value))
            self.assertNotEqual(result.returncode, 0)
            if value:
                self.assertNotIn(value, result.stderr)
        for payload in ({'原话':'原样'}, {'标杆':{'明确认可':'是','范围':'颜色'}}, {'经验':[{'做法':'无依据'}]}):
            self.assertNotEqual(self.invoke('feedback', dict(self.data, **payload)).returncode, 0)
        self.assertEqual(self.history.read_bytes(), before)
        other = self.history.rename(self.root / '其他文件')
        self.history.symlink_to(other)
        self.assertNotEqual(self.invoke('finish', self.data).returncode, 0)
        self.assertEqual(other.read_bytes(), before)

    def test_concurrent(self):
        def write(i):
            data = dict(self.data, 经验=[{'做法':f'动作落点 {i % 5}', '依据':'复看'}])
            return self.invoke('finish', data, self.main if i % 2 else self.second)
        with ThreadPoolExecutor(max_workers=5) as pool:
            replies = list(pool.map(write, range(15)))
        self.assertTrue(all(r.returncode == 0 for r in replies), [r.stderr for r in replies])
        text = self.history.read_text()
        self.assertEqual(text.count('## 复盘 ·'), 1)
        self.assertEqual(text.count('- 做法：'), 5)
        self.assertEqual(sum('无新增' in r.stdout for r in replies), 10)

    def test_delivery(self):
        source = Path(__file__).resolve().parent
        shutil.copyfile(source / 'qa.sh', self.scripts / 'qa.sh')
        for name in ('flash.mjs','stillness.mjs','stillness-profiles.json','mark_grid.py','lib'):
            (self.scripts / name).symlink_to(source / name)
        film = self.root / '成片.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=gray:s=1280x720:r=30:d=1',
                        '-f','lavfi','-i','sine=f=1000:d=1,volume=5dB','-c:v','libx264',
                        '-preset','ultrafast','-c:a','aac',film],check=True)
        def qa(name, fps, args, payload):
            env = {k:v for k,v in os.environ.items() if not k.startswith('QA_')}
            return subprocess.run(['bash',self.scripts / 'qa.sh',film,'',self.root/name,*args],
                                  input=json.dumps(payload), text=True, capture_output=True,
                                  env=dict(env, QA_FPS=fps),timeout=75)
        before = self.history.read_bytes()
        wrapper = self.root / 'ffmpeg'
        wrapper.write_text('#!/bin/bash\ncase "$*" in *"$BLOCK_FILTER"*) exit 19;; esac\nexec "' + shutil.which('ffmpeg') + '" "$@"\n')
        wrapper.chmod(0o700)
        for index, name in enumerate(('ebur128', 'blackdetect', 'silencedetect')):
            with patch.dict(os.environ, PATH=str(self.root) + os.pathsep + os.environ['PATH'], BLOCK_FILTER=name):
                bad = qa('探测失败'+str(index), '30', ['--finish'], self.data)
                self.assertEqual(bad.returncode, 1)
                self.assertIn(('响度','黑帧','静音')[index] + '检测失败', bad.stderr)
        self.assertEqual(self.history.read_bytes(), before)
        normal = qa('普通','30',[],self.data)
        self.assertEqual(normal.returncode, 0, normal.stderr + normal.stdout)
        self.assertEqual(qa('未通过','60',['--finish'],self.data).returncode, 1)
        self.assertEqual(qa('异常','30',['--finish'],{}).returncode, 2)
        self.assertEqual(self.history.read_bytes(), before)
        result = qa('交付','30',['--finish'],self.data)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertIn('新增 1',result.stdout)
        self.assertIn('高光只扫一遍', self.history.read_text())


if __name__ == '__main__':
    unittest.main()
