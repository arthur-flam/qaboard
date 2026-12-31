# /// script
# requires-python = ">=3.11"
# dependencies = ["scikit-image>=0.25", "numpy", "pillow"]
# ///
"""
Data to work on the Inputs, Annotations and Collections pages with the development server (tests/scripts/dev.py, once `up` and
`seed` ran): photos, sounds, a video (with ffmpeg), texts and tables, that three people annotated in several sets, and some collections.

    uv run tests/scripts/dev_data.py            # in dev/image-pipeline. Again: changes nothing
    uv run tests/scripts/dev_data.py --project dev/photo-suite

The files go in .dev/results/captures/. The people: dana, yoav and noa, with the password qaboard-dev.
It only talks to the server's API, with the token of .dev/token.
"""
import argparse
import json
import random
import shutil
import subprocess
import urllib.error
import urllib.request
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# in the storage: the server reads no other folder of ours
DATA = ROOT / '.dev' / 'results' / 'captures'
PASSWORD = 'qaboard-dev'

# photo in scikit-image: (folder, name, metadata, {set: [(labels, x, y, w, h, description)]}), the boxes in fractions of the photo
PHOTOS = {
  'astronaut.png': ('people', 'portrait-studio', {'scene': 'studio', 'iso': 200, 'sensor': 'imx-a'}, {
    'labels/objects': [('person', .10, .02, .75, .97, ''), ('face', .34, .10, .22, .30, '')],
    'review/missed': [('skin', .36, .14, .16, .20, 'Too warm after the new white balance: compare with 2.1')],
    'noise/flat-areas': [('flat-bright', .02, .05, .10, .18, '')]}),
  'camera.png': ('people', 'cameraman', {'scene': 'outdoor', 'iso': 1600, 'sensor': 'imx-b'}, {
    'labels/objects': [('person', .15, .12, .42, .83, ''), ('camera', .40, .20, .28, .22, '')],
    'noise/flat-areas': [('flat-bright', .70, .04, .26, .22, ''), ('flat-dark', .24, .50, .14, .16, '')]}),
  'chelsea.png': ('animals', 'cat', {'scene': 'indoor', 'iso': 800, 'sensor': 'imx-a'}, {
    'labels/objects': [('cat', .02, .02, .95, .96, ''), ('eye', .36, .34, .12, .16, ''), ('eye', .62, .33, .12, .16, '')],
    'noise/texture': [('fur', .06, .55, .25, .35, 'Fine hair: the denoiser must keep it')]}),
  'coffee.png': ('objects', 'coffee', {'scene': 'indoor', 'iso': 400, 'sensor': 'imx-a'}, {
    'labels/objects': [('cup', .25, .10, .45, .70, ''), ('spoon', .55, .45, .30, .40, '')],
    'review/missed': [('highlight', .60, .12, .10, .14, 'Clipped highlight on the rim')],
    'noise/texture': [('wood', .03, .06, .18, .30, '')]}),
  'rocket.jpg': ('night', 'launch-pad', {'scene': 'night', 'iso': 3200, 'sensor': 'imx-b'}, {
    'labels/objects': [('rocket', .46, .12, .10, .70, '')],
    'review/missed': [('flare', .30, .62, .22, .22, 'Flare around the lights'), ('banding', .02, .05, .40, .25, 'Banding in the sky')],
    'noise/flat-areas': [('flat-dark', .70, .05, .25, .30, '')]}),
  'motorcycle_left.png': ('street', 'garage-left', {'scene': 'indoor', 'iso': 640, 'sensor': 'imx-b', 'camera': 'left'}, {
    'labels/objects': [('motorcycle', .18, .25, .65, .70, ''), ('wheel', .16, .48, .26, .46, ''), ('wheel', .62, .50, .24, .44, '')]}),
  'motorcycle_right.png': ('street', 'garage-right', {'scene': 'indoor', 'iso': 640, 'sensor': 'imx-b', 'camera': 'right'}, {
    'labels/objects': [('motorcycle', .12, .25, .65, .70, '')]}),
  'coins.png': ('objects', 'coins', {'scene': 'indoor', 'iso': 100, 'sensor': 'imx-a'}, {
    'labels/objects': [('coin', .03 + .16 * i, .10 + .23 * j, .12, .17, '') for i in range(6) for j in range(4)]}),
  'hubble_deep_field.jpg': ('night', 'deep-field', {'scene': 'night', 'iso': 6400, 'sensor': 'imx-c'}, {
    'noise/flat-areas': [('flat-dark', .10, .70, .10, .10, ''), ('flat-dark', .55, .30, .08, .08, '')]}),
  'moon.png': ('night', 'moon', {'scene': 'night', 'iso': 3200, 'sensor': 'imx-c'}, {}),
  'page.png': ('documents', 'scanned-page', {'scene': 'document', 'iso': 100, 'sensor': 'imx-a'}, {
    'review/missed': [('shadow', .0, .55, .35, .45, 'The shadow of the page hides the text')]}),
  'text.png': ('documents', 'handwriting', {'scene': 'document', 'iso': 200, 'sensor': 'imx-a'}, {}),
  'retina.jpg': ('medical', 'retina', {'scene': 'medical', 'sensor': 'fundus'}, {'labels/objects': [('optic-disc', .16, .40, .16, .18, '')]}),
  'ihc.png': ('medical', 'tissue', {'scene': 'medical', 'sensor': 'microscope'}, {}),
}
DESCRIPTIONS = {
  'labels/objects': 'The ground truth: every object that the detector should find',
  'review/missed': 'What to look at before a release, with the reason',
  'noise/flat-areas': 'Where we measure noise: no texture, no gradient',
  'noise/texture': 'Where we measure how much detail the denoiser keeps',
  'audio/events': 'What is heard, and when',
}
WHO = {'labels/objects': 'yoav', 'review/missed': 'dana', 'noise/flat-areas': 'noa', 'noise/texture': 'noa', 'audio/events': 'dana'}


class Api:
  def __init__(self, server: str, token: str, project: str):
    self.server, self.token, self.project = server, token, project

  def __call__(self, method: str, path: str, body=None, ok=()):
    request = urllib.request.Request(f'{self.server}/api/v1/{path}', method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': f'Bearer {self.token}', 'Origin': self.server})
    try:
      with urllib.request.urlopen(request, timeout=120) as response:
        return json.loads(response.read() or b'null')
    except urllib.error.HTTPError as error:
      if error.code in ok:
        return None
      raise SystemExit(f'{method} {path}: {error.code} {error.read().decode()[:500]}') from None


def make_files():
  import numpy as np
  import skimage
  from PIL import Image
  source = Path(skimage.__file__).parent / 'data'
  for original, (folder, name, _, _) in PHOTOS.items():
    path = DATA / folder / f'{name}{Path(original).suffix}'
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
      shutil.copy(source / original, path)
  sounds = DATA / 'sounds'
  sounds.mkdir(exist_ok=True)
  rate, noise = 16000, np.random.default_rng(0)
  for name, events in SOUNDS.items():
    t = np.arange(rate * 12) / rate
    signal = .02 * noise.standard_normal(len(t))
    for label, start, end in events:
      inside = (t >= start) & (t < end)
      if label == 'wind':
        signal[inside] += np.convolve(.6 * noise.standard_normal(inside.sum()), np.ones(40) / 40, 'same')
      elif label == 'speech':
        signal[inside] += .3 * np.sin(2 * np.pi * 180 * t[inside]) * (np.sin(2 * np.pi * 3 * t[inside]) > 0) + .15 * np.sin(2 * np.pi * 720 * t[inside])
      else:
        signal[inside] += .5 * np.sin(2 * np.pi * 440 * t[inside])
    with wave.open(str(sounds / name), 'wb') as f:
      f.setnchannels(1)
      f.setsampwidth(2)
      f.setframerate(rate)
      f.writeframes((np.clip(signal, -1, 1) * 32000).astype('<i2').tobytes())
  if shutil.which('ffmpeg') and not (DATA / 'street' / 'pass-by.mp4').exists():
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                    str(DATA / 'street' / 'pass-by.mp4')], check=True)
  texts = DATA / 'texts'
  texts.mkdir(exist_ok=True)
  rng = random.Random(0)
  (texts / 'support-ticket-001.txt').write_text('\n'.join([
    'Subject: The export button does nothing', '', 'Hi,', 'Since Monday, clicking Export on a report with more than 10,000 rows does nothing.',
    'No message, no file. With a smaller report, it works.', 'We tried Chrome 131 and Firefox 133.', '', 'It blocks our monthly closing, on the 31st.', '', 'Thanks,', 'Lena']) + '\n')
  (texts / 'support-ticket-002.txt').write_text('Subject: Refund\n\nHello, I was charged twice in December.\nOrder 4417-A. Please refund one of the two.\n\nRegards,\nOmar\n')
  (texts / 'answer-short.json').write_text(json.dumps({'question': 'What is the capital of Australia?', 'answer': 'Sydney is the capital of Australia.', 'sources': ['atlas.pdf']}, indent=2) + '\n')
  (texts / 'device.log').write_text('\n'.join(
    f'2027-01-04T10:{i // 60:02}:{i % 60:02}Z {"ERROR sensor: i2c timeout, retrying" if 40 <= i < 46 else "WARN thermal: throttling at 85C" if i == 71 else f"INFO frame {i} exposure={rng.randint(5, 33)}ms gain={rng.randint(1, 16)}"}'
    for i in range(120)) + '\n')
  (texts / 'imu.csv').write_text('time,ax,ay,az\n' + '\n'.join(f'{i / 50:.2f},{rng.gauss(0, .05) + (2 if 120 < i < 140 else 0):.3f},{rng.gauss(0, .05):.3f},{9.81 + rng.gauss(0, .05):.3f}' for i in range(300)) + '\n')
  (texts / 'README.md').write_text('# Capture notes\n\n- Tripod, 50 cm\n- Lens cleaned **before** the second series\n')


SOUNDS = {
  'interview-windy.wav': [('speech', 0.8, 4.2), ('wind', 3.5, 8.0), ('speech', 8.5, 11.5)],
  'horn-far.wav': [('horn', 2.0, 3.1), ('horn', 6.2, 7.0), ('wind', 9.0, 11.8)],
  'silence.wav': [],
}


def main():
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  parser.add_argument('--project', default='dev/image-pipeline', help='a project of `dev.py seed`')
  args = parser.parse_args()
  state = ROOT / '.dev' / 'state.json'
  if not state.exists():
    raise SystemExit('No development server: uv run tests/scripts/dev.py up, then seed')
  server = f"http://127.0.0.1:{json.loads(state.read_text())['ports']['server']}"
  admin = Api(server, (ROOT / '.dev' / 'token').read_text().strip(), args.project)
  make_files()

  from PIL import Image
  metadata = {f'{folder}/{name}{Path(original).suffix}': said for original, (folder, name, said, _) in PHOTOS.items()}
  files = sorted(p.relative_to(DATA).as_posix() for p in DATA.rglob('*') if p.is_file())
  added = admin('POST', 'inputs', {'project': args.project, 'inputs': [{'database': str(DATA), 'path': f, 'metadata': metadata.get(f, {'scene': f.split('/')[0]})} for f in files]})
  ids = dict(zip(files, (i['public_id'] for i in added['inputs']), strict=True))

  by_set: dict = {}
  for original, (folder, name, _, sets) in PHOTOS.items():
    path = f'{folder}/{name}{Path(original).suffix}'
    width, height = Image.open(DATA / path).size
    for set_name, boxes in sets.items():
      by_set.setdefault(set_name, {})[path] = [
        {'labels': [label], 'description': why, 'region': {'type': 'bbox', 'x': round(x * width), 'y': round(y * height), 'w': round(w * width), 'h': round(h * height)}}
        for label, x, y, w, h, why in boxes]
  by_set['audio/events'] = {f'sounds/{name}': [{'labels': [label], 'region': {'type': 'interval', 'start': start, 'end': end}} for label, start, end in events] for name, events in SOUNDS.items() if events}

  people = {}
  for who, full_name in (('dana', 'Dana Levi'), ('yoav', 'Yoav Cohen'), ('noa', 'Noa Peretz')):
    admin('POST', 'admin/users', {'user_name': who, 'full_name': full_name, 'email': f'{who}@example.com', 'password': PASSWORD}, ok=(400, 409))
    people[who] = Api(server, sign_in(server, who), args.project)
  for name, inputs in by_set.items():
    saved = people[WHO[name]]('POST', 'annotations/import', {'project': args.project, 'set': name, 'description': DESCRIPTIONS[name], 'inputs': [{'input': ids[path], 'annotations': found} for path, found in inputs.items()]})
    print(f"{name}: {saved['added']} added, {saved['unchanged']} unchanged, {len(saved['refused'])} refused")

  people['dana'](*make_collection(args.project, 'night/hard-cases', 'Dark scenes where the denoiser fails first', [ids[f] for f in files if f.startswith('night/')]), ok=(409,))
  people['yoav'](*make_collection(args.project, 'release/smoke', 'A photo of each kind, for every commit', [ids[f] for f in files if f.rsplit('.')[-1] in ('png', 'jpg')][::2]), ok=(409,))
  admin(*make_collection(args.project, 'mixed/everything', 'Every kind of file', list(ids.values())), ok=(409,))
  print(f'Done: http://localhost:{json.loads(state.read_text())["ports"]["web"]}/{args.project}/annotations')


def make_collection(project, name, description, inputs):
  return 'POST', 'collections', {'project': project, 'name': name, 'description': description, 'inputs': inputs, 'shared': True}


def sign_in(server: str, who: str) -> str:
  import http.cookiejar
  import urllib.parse
  opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
  headers = {'Origin': server}
  opener.open(urllib.request.Request(f'{server}/api/v1/user/auth/', data=urllib.parse.urlencode({'username': who, 'password': PASSWORD}).encode(), headers=headers), timeout=60).read()
  body = json.dumps({'name': 'tests/scripts/dev_data.py', 'scopes': ['read', 'act', 'ingest']}).encode()
  answer = opener.open(urllib.request.Request(f'{server}/api/v1/user/tokens', data=body, headers={**headers, 'Content-Type': 'application/json'}), timeout=60).read()
  return json.loads(answer)['token']


if __name__ == '__main__':
  main()
