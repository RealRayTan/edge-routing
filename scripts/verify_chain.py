"""Verify an EdgeTunnel entrance IP end-to-end using a local sing-box runtime."""
import argparse
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

RUNTIME_VERSION = '1.14.2'
ARCHIVE_HASHES = {
    'linux-amd64': 'a684484d7477d1437282ee411f4d131d0340aaad60a7868841ebd5d87dd8a0c6',
    'darwin-arm64': '925c5382eca8492b0150f868a6db20b18290a38700e621724b3703fd453e032d',
}


def load_profile(work):
    """Load and validate the private WS+TLS node profile without leaking credentials."""
    raw = os.getenv('NODE_PROFILE_JSON')
    if not raw and not os.getenv('GITHUB_ACTIONS'):
        path = work / 'node-profile.json'
        raw = path.read_text() if path.exists() else None
    if not raw:
        raise RuntimeError('Missing private node test profile')
    try:
        source = json.loads(raw)
        profile = {
            k: copy.deepcopy(source[k])
            for k in ('type', 'uuid', 'password', 'server_port', 'tls', 'transport', 'flow')
            if k in source
        }
        if profile['type'] not in ('vless', 'trojan'):
            raise ValueError()
        if not profile['tls']['enabled'] or profile['tls'].get('insecure'):
            raise ValueError()
        if profile['transport']['type'] != 'ws':
            raise ValueError()
        if not profile['tls']['server_name'] or not profile['transport']['headers']['Host']:
            raise ValueError()
        if not profile.get('uuid' if profile['type'] == 'vless' else 'password'):
            raise ValueError()
        profile['server_port'] = int(profile.get('server_port', 443))
    except Exception:
        raise RuntimeError('Invalid private node profile; expected authenticated WS TLS') from None
    return profile


def prepare_runtime(work):
    """Ensure the pinned, checksum-verified sing-box binary is available in work."""
    target = (
        {'Linux': 'linux', 'Darwin': 'darwin'}[platform.system()]
        + '-'
        + {'x86_64': 'amd64', 'arm64': 'arm64'}[platform.machine()]
    )
    if target not in ARCHIVE_HASHES:
        raise RuntimeError('Unsupported node-check runtime architecture')
    archive = work / f'sing-box-{RUNTIME_VERSION}-{target}.tar.gz'
    if not archive.exists():
        url = f'https://github.com/SagerNet/sing-box/releases/download/v{RUNTIME_VERSION}/{archive.name}'
        with urllib.request.urlopen(url, timeout=45) as response:
            archive.write_bytes(response.read())
    payload = archive.read_bytes()
    if hashlib.sha256(payload).hexdigest() != ARCHIVE_HASHES[target]:
        raise RuntimeError('Node-check runtime checksum mismatch')
    binary = work / 'sing-box'
    if not binary.exists():
        with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as bundle:
            member = next(m for m in bundle.getmembers() if m.isfile() and m.name.endswith('/sing-box'))
            binary.write_bytes(bundle.extractfile(member).read())
        binary.chmod(0o755)
        if platform.system() == 'Darwin':
            subprocess.run(['codesign', '--force', '--sign', '-', str(binary)], capture_output=True)
    return binary


def make_config(profile, ip, port):
    """Build an isolated sing-box config binding only to 127.0.0.1 for the candidate IP."""
    outbound = copy.deepcopy(profile)
    outbound.update({'tag': 'tested-node', 'server': ip, 'network': 'tcp'})
    return {
        'log': {'disabled': True},
        'inbounds': [{'type': 'mixed', 'tag': 'test-in', 'listen': '127.0.0.1', 'listen_port': port}],
        'outbounds': [outbound],
        'route': {'final': 'tested-node'},
    }


def classify_request(exit_code, code, size, expected, marker, body):
    """Map curl exit codes, HTTP status, and challenge pages to failure reasons."""
    if exit_code:
        return {
            28: 'timeout',
            60: 'tls_error',
            7: 'connection_error',
            35: 'tls_error',
            56: 'receive_error',
            52: 'empty_response',
        }.get(exit_code, 'transport_error')
    accepted = expected if isinstance(expected, tuple) else (expected,)
    if code not in accepted:
        return 'unexpected_http_status'
    lower = body.lower()
    if any(word in lower for word in (b'<title>just a moment', b'attention required!', b'cf-chl-')):
        return 'challenge_page'
    if marker and (size < 100 or marker not in lower):
        return 'unexpected_page'
    return None


def proxy_request(port, url, directory, expected=200, marker=None):
    """Execute an HTTPS request strictly through the local proxy with no direct fallback."""
    body_file = directory / 'response.bin'
    args = [
        'curl', '--silent', '--show-error', '--http1.1',
        '--proxy', f'http://127.0.0.1:{port}', '--noproxy', '',
        '--connect-timeout', '5', '--max-time', '20',
        '--location', '--max-redirs', '3',
        '--proto', '=https', '--proto-redir', '=https',
        '--user-agent', 'Mozilla/5.0', '--max-filesize', '4194304',
        '--output', str(body_file),
        '--write-out', '%{http_code} %{time_total} %{size_download} %{speed_download}',
        url,
    ]
    result = subprocess.run(args, capture_output=True, text=True, timeout=25)
    try:
        code, duration, size, speed = result.stdout.strip().split()
        code, duration, size, speed = int(code), float(duration), int(float(size)), float(speed)
    except ValueError:
        code, duration, size, speed = 0, 0, 0, 0
    payload = body_file.read_bytes() if body_file.exists() else b''
    body = payload[:1024 * 1024]
    failure = classify_request(result.returncode, code, size, expected, marker, body)
    return {
        'http_status': code,
        'duration_ms': round(duration * 1000, 1),
        'bytes': size,
        'speed_kib_s': round(speed / 1024, 1),
        'failure': failure,
    }


def parse_trace(text):
    """Parse Cloudflare cdn-cgi/trace key=value format."""
    data = {}
    for line in text.splitlines():
        if '=' in line:
            key, value = line.split('=', 1)
            data[key.strip()] = value.strip()
    return data


def verify_general_egress(port, directory):
    """Check general egress through an external IP diagnosis endpoint."""
    result = proxy_request(port, 'https://api.ipify.org?format=json', directory, expected=200)
    body_file = directory / 'response.bin'
    payload = {}
    if body_file.exists():
        try:
            payload = json.loads(body_file.read_text(encoding='utf-8', errors='replace'))
        except Exception:
            pass
    ip = payload.get('ip')
    return {
        'status': 'passed' if not result['failure'] and ip else 'failed',
        'http_status': result.get('http_status'),
        'duration_ms': result.get('duration_ms'),
        'egress_ip': ip,
        'failure': result.get('failure'),
    }


def verify_gemini_egress(port, directory):
    """Check Gemini accessibility and detect regional or challenge blocks."""
    result = proxy_request(port, 'https://gemini.google.com/', directory, expected=(200, 301, 302))
    body_file = directory / 'response.bin'
    payload = body_file.read_bytes() if body_file.exists() else b''
    lower = payload.lower()

    if result['failure']:
        return {
            'status': 'failed',
            'reason': result['failure'],
            'http_status': result.get('http_status'),
            'duration_ms': result.get('duration_ms'),
        }

    if any(marker in lower for marker in (
        b"gemini isn't currently supported in your country",
        b'gemini is not currently supported in your country',
        b'gemini isn\xe2\x80\x99t currently supported in your country',
        b'gemini is not available in your country',
        b'gemini isn\xe2\x80\x99t available in your country',
    )):
        return {
            'status': 'region_rejected',
            'reason': 'explicit_region_notice',
            'http_status': result.get('http_status'),
            'duration_ms': result.get('duration_ms'),
        }

    if any(w in lower for w in (b'<title>sorry...', b'google.com/sorry', b'recaptcha', b'cf-chl-')):
        return {
            'status': 'blocked',
            'reason': 'bot_or_captcha_challenge',
            'http_status': result.get('http_status'),
            'duration_ms': result.get('duration_ms'),
        }

    return {
        'status': 'passed',
        'reason': 'accessible',
        'http_status': result.get('http_status'),
        'duration_ms': result.get('duration_ms'),
    }


def verify_node_chain(ip, profile, binary, work, check_gemini=False):
    """Execute end-to-end verification on a candidate entrance IP."""
    report = {
        'entrance_ip': ip,
        'chain_healthy': False,
        'general_egress': None,
        'gemini_check': None,
        'failure': None,
    }
    process = None
    with tempfile.TemporaryDirectory(prefix='verify-', dir=work) as folder:
        directory = Path(folder)
        with socket.socket() as reservation:
            reservation.bind(('127.0.0.1', 0))
            port = reservation.getsockname()[1]

        config_path = directory / 'config.json'
        fd = os.open(config_path, os.O_WRONLY | os.O_CREAT, 0o600)
        with os.fdopen(fd, 'w') as handle:
            json.dump(make_config(profile, ip, port), handle)

        try:
            child_env = {k: v for k, v in os.environ.items() if k != 'NODE_PROFILE_JSON'}
            process = subprocess.Popen(
                [str(binary), 'run', '-c', str(config_path)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                env=child_env,
            )
            deadline = time.monotonic() + 5
            ready = False
            while time.monotonic() < deadline and process.poll() is None:
                try:
                    with socket.create_connection(('127.0.0.1', port), timeout=0.1):
                        ready = True
                    break
                except OSError:
                    time.sleep(0.05)

            if not ready:
                report['failure'] = 'runtime_start_failed'
                return report

            general = verify_general_egress(port, directory)
            report['general_egress'] = general

            if check_gemini:
                gemini = verify_gemini_egress(port, directory)
                report['gemini_check'] = gemini
                healthy = general['status'] == 'passed' and gemini['status'] == 'passed'
                failure = general.get('failure') or (None if gemini['status'] == 'passed' else gemini.get('reason'))
            else:
                healthy = general['status'] == 'passed'
                failure = general.get('failure')

            report['chain_healthy'] = healthy
            report['failure'] = None if healthy else failure
            return report
        finally:
            if process:
                process.terminate()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def main():
    parser = argparse.ArgumentParser(description='Verify EdgeTunnel entrance and egress routing chain')
    parser.add_argument('--ip', required=True, help='Candidate entrance IP address')
    parser.add_argument('--workdir', default='.work', help='Working directory for runtime artifacts')
    parser.add_argument('--check-gemini', action='store_true', help='Also require Gemini web accessibility')
    args = parser.parse_args()

    work = Path(args.workdir).resolve()
    work.mkdir(exist_ok=True)

    profile = load_profile(work)
    binary = prepare_runtime(work)

    print(f'Starting verification for entrance: {args.ip}')
    report = verify_node_chain(args.ip, profile, binary, work, check_gemini=args.check_gemini)

    print(json.dumps(report, indent=2, ensure_ascii=False))
    if not report['chain_healthy']:
        sys.exit(1)


if __name__ == '__main__':
    main()
