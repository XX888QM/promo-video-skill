import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CameraHelper, Group, PerspectiveCamera, Scene, Vector2, Vector3, Vector4, type WebGLRenderer} from 'three';
import {createCameraPreview} from './camera-preview.ts';

function fixture() {
  const scene = new Scene();
  const rig = new Group();
  const camera = new PerspectiveCamera(90, 1, 0.5, 20);
  const observer = new PerspectiveCamera(50, 4);
  observer.layers.set(1);
  rig.rotation.y = Math.PI / 2;
  rig.position.x = 10;
  camera.position.z = 2;
  rig.add(camera);
  scene.add(rig);

  const viewport = new Vector4(5, 6, 70, 80);
  const scissor = new Vector4(1, 2, 30, 40);
  const setRect = (rect: Vector4) => (x: Vector4 | number, y = 0, w = 0, h = 0) =>
    typeof x === 'number' ? rect.set(x, y, w, h) : rect.copy(x);
  let clipped = false;
  const passes: {original: boolean; rect: number[]; layer: Scene}[] = [];
  const renderer = {
    autoClear: true,
    getRenderTarget: (): object | null => null,
    getSize: (out: Vector2) => out.set(800, 800),
    getViewport: (out: Vector4) => out.copy(viewport),
    getScissor: (out: Vector4) => out.copy(scissor),
    setViewport: setRect(viewport),
    setScissor: setRect(scissor),
    getScissorTest: () => clipped,
    setScissorTest: (value: boolean) => { clipped = value; },
    clear() {},
    clearDepth() {},
    render(layer: Scene, lens: PerspectiveCamera) {
      layer.updateMatrixWorld();
      assert.ok(lens === observer, '观察画布不应重绘主机位');
      assert.equal(lens.layers.mask, 1 << 1);
      assert.ok(clipped && scissor.equals(viewport));
      if (layer !== scene) {
        assert.equal(renderer.autoClear, false);
        const visible: string[] = [];
        layer.traverseVisible(obj => {
          if ('geometry' in obj && obj.layers.test(lens.layers)) visible.push(obj.type);
        });
        assert.deepEqual(visible.sort(), ['CameraHelper', 'Line', 'Points']);
      }
      assert.ok(scene.children.length === 1 && scene.children[0] === rig);
      assert.equal(scene.getObjectByProperty('type', 'CameraHelper'), undefined);
      passes.push({original: layer === scene, rect: viewport.toArray(), layer});
    },
  };
  const state = () => [viewport.toArray(), scissor.toArray(), clipped, renderer.autoClear];
  const before = state();
  const preview = createCameraPreview([new Vector3(), new Vector3(1, 2, 3)]);
  const draw = (depth: number) => {
    const target = new Vector3(rig.position.x + 2 - depth, 1, -1);
    preview.draw(renderer as unknown as WebGLRenderer, scene, camera, observer, target);
  };
  return {renderer, rig, camera, observer, passes, draw, preview, restored: () => assert.deepEqual(state(), before)};
}

test('只绘观察画布并等比居中，非默认层可见辅助物，跳帧后更新世界位姿和视锥', () => {
  const {rig, camera, observer, draw, passes, preview, restored} = fixture();
  let disposed = false;
  for (const [depth, zoom, aspect] of [[8, 1, 4], [4, 2, 0.25], [4, 1, 4], [8, 1, 4]]) {
    observer.aspect = aspect;
    observer.updateProjectionMatrix();
    rig.position.x = depth * 2;
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
    const projection = camera.projectionMatrix.clone();
    draw(depth);
    restored();
    const rect = aspect === 4 ? [0, 300, 800, 200] : [300, 0, 200, 800];
    assert.deepEqual(passes.map(p => [p.original, p.rect]), [[true, rect], [false, rect]]);
    const helper = passes[1].layer.getObjectByProperty('type', 'CameraHelper');
    assert.ok(helper instanceof CameraHelper && helper.visible);
    assert.ok(helper.matrixWorld.elements.every((v, i) => Math.abs(v - camera.matrixWorld.elements[i]) < 1e-8));
    helper.geometry.computeBoundingBox();
    const box = helper.geometry.boundingBox!;
    assert.ok(Math.abs(box.min.z + depth) < 1e-5);
    assert.ok(Math.abs(box.max.x - depth / zoom) < 1e-5);
    assert.ok(camera.projectionMatrix.equals(projection));
    assert.equal(camera.far, 20);
    helper.geometry.addEventListener('dispose', () => { disposed = true; });
    passes.length = 0;
  }
  assert.equal(disposed, false);
  preview.dispose();
  assert.equal(disposed, true);
  assert.throws(() => draw(5), /释放/);
});

test('观察层绘制异常时透传错误并恢复渲染器', () => {
  const {renderer, preview, draw, restored, passes} = fixture();
  const render = renderer.render;
  const failure = new Error('观察层绘制失败');
  renderer.render = (layer, lens) => {
    render(layer, lens);
    if (passes.length === 2) throw failure;
  };
  assert.throws(() => draw(5), error => error === failure);
  restored();
  preview.dispose();
});

test('拒绝背后、近远平面外的目标和非画布渲染，不输出半帧', () => {
  const {renderer, preview, draw, restored, passes} = fixture();
  for (const depth of [-3, 0.25, 21]) assert.throws(() => draw(depth), /深度|裁剪/);
  renderer.getRenderTarget = () => ({});
  assert.throws(() => draw(5), /画布|离屏/);
  restored();
  assert.equal(passes.length, 0);
  preview.dispose();
});
