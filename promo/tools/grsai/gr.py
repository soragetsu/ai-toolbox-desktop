#!/usr/bin/env python3
"""grsai 极简客户端（照抄 plugins/image/src/grsai-direct.ts 的协议）。Key 只在运行时读取，绝不打印。"""
import json, os, sys, time, urllib.request, urllib.error

SCR = os.path.dirname(os.path.abspath(__file__))
KEY = open(os.path.join(SCR, 'grsai.key')).read().strip()
NODES = ['https://grsaiapi.com', 'https://grsai.dakka.com.cn']
BASE = os.environ.get('GRSAI_BASE', NODES[0])
STATES = {'running', 'succeeded', 'failed', 'violation'}


def scrub(s):
    return str(s).replace(KEY, '***')


def call(path, body=None, base=None):
    base = base or BASE
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method='POST' if data else 'GET')
    req.add_header('authorization', 'Bearer ' + KEY)
    if data:
        req.add_header('content-type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            status, text = r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        status, text = e.code, e.read().decode('utf-8', 'replace')
    try:
        j = json.loads(text)
    except Exception:
        j = None
    if isinstance(j, dict) and not j.get('status') and isinstance(j.get('data'), dict):
        j = j['data']
    if isinstance(j, dict) and j.get('status') in STATES:
        return j
    raise RuntimeError(scrub(f'HTTP {status}: {text[:500]}'))


def submit(body):
    return call('/v1/api/generate', {**body, 'replyType': 'async'})


def result(tid):
    return call('/v1/api/result?id=' + urllib.parse.quote(tid))


def download(url, dest):
    for i in range(4):
        try:
            req = urllib.request.Request(url, headers={'user-agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=300) as r, open(dest + '.part', 'wb') as f:
                while True:
                    b = r.read(1 << 16)
                    if not b:
                        break
                    f.write(b)
            os.replace(dest + '.part', dest)
            return True
        except Exception as e:
            print('download retry', i, scrub(e), flush=True)
            time.sleep(5)
    return False


import urllib.parse  # noqa: E402


def run_jobs(jobs_file, outdir, interval=10, timeout=1800):
    """jobs_file: [{name, body}]；状态写 jobs_file + '.state.json'（不含 Key、不含首帧 base64）"""
    jobs = json.load(open(jobs_file))
    st_path = jobs_file + '.state.json'
    state = json.load(open(st_path)) if os.path.exists(st_path) else {}
    os.makedirs(outdir, exist_ok=True)

    def save():
        json.dump(state, open(st_path, 'w'), ensure_ascii=False, indent=1)

    for j in jobs:
        n = j['name']
        if n in state and state[n].get('id') and state[n].get('status') != 'error':
            continue
        body = j['body']
        if 'images_from' in j:
            import base64, mimetypes
            p = j['images_from']
            mt = mimetypes.guess_type(p)[0] or 'image/jpeg'
            body = {**body, 'images': ['data:%s;base64,%s' % (mt, base64.b64encode(open(p, 'rb').read()).decode())]}
        meta = {k: v for k, v in body.items() if k != 'images'}
        if 'images_from' in j:
            meta['firstFrame'] = os.path.basename(j['images_from'])
        try:
            t = submit(body)
            state[n] = {'id': t.get('id'), 'status': t['status'], 'req': meta}
            print('submitted', n, t.get('id'), t['status'], flush=True)
        except Exception as e:
            state[n] = {'status': 'error', 'error': scrub(e), 'req': meta}
            print('SUBMIT FAIL', n, scrub(e), flush=True)
        save()
        time.sleep(1)

    t0 = time.time()
    while time.time() - t0 < timeout:
        pending = [n for n, s in state.items() if s.get('status') == 'running']
        if not pending:
            break
        for n in pending:
            s = state[n]
            try:
                r = result(s['id'])
            except Exception as e:
                print('poll err', n, scrub(e), flush=True)
                continue
            s['progress'] = r.get('progress')
            if r['status'] == 'running':
                continue
            s['status'] = r['status']
            s['error'] = r.get('error') or r.get('failure_reason')
            urls = [x.get('url') for x in (r.get('results') or []) if x.get('url')]
            s['urls'] = urls
            files = []
            for i, u in enumerate(urls):
                ext = os.path.splitext(urllib.parse.urlparse(u).path)[1] or '.bin'
                dest = os.path.join(outdir, f'{n}{"" if i == 0 else "_" + str(i)}{ext}')
                if download(u, dest):
                    files.append(os.path.basename(dest))
            s['files'] = files
            print('done', n, s['status'], s.get('error') or '', files, flush=True)
            save()
        save()
        time.sleep(interval)
    for n, s in state.items():
        print(n, s.get('status'), s.get('id'), s.get('files'), s.get('error') or '')


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'test':
        for b in NODES:
            try:
                print(b, call('/v1/api/result?id=ping-%d' % time.time(), base=b))
            except Exception as e:
                print(b, 'ERR', scrub(e))
    elif cmd == 'raw':  # 调试：查询单个任务原始返回
        print(json.dumps(result(sys.argv[2]), ensure_ascii=False)[:2000])
    elif cmd == 'run':
        run_jobs(sys.argv[2], sys.argv[3])
