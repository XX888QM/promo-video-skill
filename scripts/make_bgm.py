import argparse
import os
import sys

ACE = os.environ.get('ACE_DIR', os.path.expanduser('~/promo-video/配音/ACE-Step-1.5'))
DEFAULT_CAPTION = (
    'Modern, premium technology product promo music. A warm piano motif and clean plucky synth arpeggios over a tight, '
    'punchy electronic beat with deep round bass, soft claps and airy pads. Confident, bright, uplifting and forward-moving, '
    'like an Apple-style product launch film. Clean, uncluttered mix that leaves room for a voice-over. '
    'Steady, even energy from start to finish, no long pauses. Instrumental, no vocals.'
)
parser = argparse.ArgumentParser()
parser.add_argument('--out', required=True)
parser.add_argument('--caption', default=DEFAULT_CAPTION)
parser.add_argument('--bpm', type=int, default=112)
parser.add_argument('--key', default='C Major')
parser.add_argument('--seconds', type=int, default=120)
parser.add_argument('--seeds', default='33,55')
args = parser.parse_args()
out = os.path.abspath(args.out)
os.makedirs(out, exist_ok=True)
seeds = [int(x) for x in args.seeds.split(',')]

os.chdir(ACE)
sys.path.insert(0, ACE)
from acestep.handler import AceStepHandler  # noqa: E402
from acestep.llm_inference import LLMHandler  # noqa: E402
from acestep.inference import GenerationParams, GenerationConfig, generate_music  # noqa: E402

dit = AceStepHandler()
msg, ok = dit.initialize_service(project_root=ACE, config_path='acestep-v15-turbo', device='auto')
assert ok, msg
lm = LLMHandler()
msg, ok = lm.initialize(checkpoint_dir=os.path.join(ACE, 'checkpoints'), lm_model_path='acestep-5Hz-lm-1.7B', backend='mlx', device='auto')
assert ok, msg

params = GenerationParams(task_type='text2music', caption=args.caption, lyrics='[Instrumental]', instrumental=True,
                          bpm=args.bpm, keyscale=args.key, timesignature='4', duration=args.seconds,
                          inference_steps=8, shift=3.0, thinking=True)
result = generate_music(dit, lm, params, GenerationConfig(batch_size=len(seeds), use_random_seed=False, seeds=seeds, audio_format='wav'), save_dir=out)
assert result.success, result.error or result.status_message
for seed, audio in zip(seeds, result.audios):
    print('BGM', seed, audio['path'], flush=True)
