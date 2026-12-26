#!/usr/bin/env python3
import base64
import collections
import hashlib
import http.server
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))

CONFIG = {
    "service_account": os.path.join(SCRIPT_DIR, "vertex-sa.json"),
    "project": "voltaic-azimuth-517902-d6",
    "location": "global",
    "fallback_locations": ["us", "eu"],
    "retry_rounds": 3,
    "upstream_base": "",
    "host": "127.0.0.1",
    "port": 8787,
    "api_key": "admin123",
    "models": [
        "google/gemini-4-argon",
        "google/gemini-4-carbon",
        "google/gemini-4-hydrogen",
        "google/gemini-4-neon",
        "google/gemini-3.1-pro-preview",
        "google/gemini-3.8-flash",
        "google/gemini-3.7-flash",
        "google/gemini-3.5-flash",
        "google/gemini-3.5-flash-lite",
        "google/gemini-3-flash-preview",
        "google/gemini-3.1-flash-lite",
    ],
    "proxy": "http://127.0.0.1:1088",
    "timeout": 600.0,
}

OAUTH_SCOPE = "https://www.googleapis.com/auth/cloud-platform"
DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
THINKING_LEVELS = {
    "minimal": "LOW",
    "low": "LOW",
    "medium": "MEDIUM",
    "high": "HIGH",
    "xhigh": "HIGH",
    "max": "HIGH",
}
DISABLE_THINKING_EFFORTS = {"none", "off", "disabled", "false"}
THINK_OPEN_TAG = chr(60) + "thinking" + chr(62)
THINK_CLOSE_TAG = chr(60) + "/thinking" + chr(62)
CACHE_FILE = os.path.join(SCRIPT_DIR, ".vertex-thought-signature.cache")
SHA256_DIGEST_INFO = bytes.fromhex("3031300d060960864801650304020105000420")


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _read_der_length(data, index):
    first = data[index]
    index += 1
    if first < 0x80:
        return first, index
    count = first & 0x7F
    if count == 0 or index + count > len(data):
        raise ValueError("invalid DER length")
    return int.from_bytes(data[index:index + count], "big"), index + count


def _der_element(data, index):
    if index >= len(data):
        raise ValueError("truncated DER data")
    tag = data[index]
    length, index = _read_der_length(data, index + 1)
    end = index + length
    if end > len(data):
        raise ValueError("truncated DER value")
    return tag, data[index:end], end


def _der_children(payload):
    children = []
    index = 0
    while index < len(payload):
        tag, value, index = _der_element(payload, index)
        children.append((tag, value))
    return children


def load_rsa_private_key(pem):
    body = "".join(
        line.strip()
        for line in pem.strip().splitlines()
        if line.strip() and not line.strip().startswith("-----")
    )
    der = base64.b64decode(body)
    tag, payload, _ = _der_element(der, 0)
    if tag != 0x30:
        raise ValueError("unsupported private key encoding")
    children = _der_children(payload)
    if len(children) >= 3 and children[1][0] == 0x30 and children[2][0] == 0x04:
        tag, payload, _ = _der_element(children[2][1], 0)
        if tag != 0x30:
            raise ValueError("unsupported private key encoding")
        children = _der_children(payload)
    if len(children) < 4 or any(children[i][0] != 0x02 for i in range(4)):
        raise ValueError("unsupported RSA private key structure")
    modulus = int.from_bytes(children[1][1], "big")
    private_exponent = int.from_bytes(children[3][1], "big")
    return modulus, private_exponent


def rsa_sign_sha256(message, modulus, private_exponent):
    key_size = (modulus.bit_length() + 7) // 8
    digest_info = SHA256_DIGEST_INFO + hashlib.sha256(message).digest()
    pad_length = key_size - len(digest_info) - 3
    if pad_length < 8:
        raise ValueError("RSA key is too small for RS256")
    block = b"\x00\x01" + (b"\xff" * pad_length) + b"\x00" + digest_info
    signature = pow(int.from_bytes(block, "big"), private_exponent, modulus)
    return signature.to_bytes(key_size, "big")


def normalize_proxy(value):
    proxy = (value or "").strip()
    if not proxy or proxy.lower() == "none":
        return ""
    if "://" not in proxy:
        proxy = "http://" + proxy
    return proxy


def build_proxy_opener(proxy_url):
    if proxy_url:
        handler = urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
    else:
        handler = urllib.request.ProxyHandler({})
    return urllib.request.build_opener(handler)


class TokenSource:
    def __init__(self, service_account_path, opener=None):
        with open(service_account_path, "r", encoding="utf-8") as handle:
            account = json.load(handle)
        self.client_email = str(account.get("client_email") or "")
        self.project_id = str(account.get("project_id") or "")
        self.token_uri = str(account.get("token_uri") or DEFAULT_TOKEN_URI)
        self.key_id = str(account.get("private_key_id") or "")
        private_key = account.get("private_key")
        if not self.client_email or not isinstance(private_key, str) or not private_key.strip():
            raise ValueError("service account JSON requires client_email and private_key")
        self.modulus, self.private_exponent = load_rsa_private_key(private_key)
        self.opener = opener or urllib.request.build_opener()
        self._lock = threading.Lock()
        self._access_token = ""
        self._expires_at = 0.0

    def _build_assertion(self):
        now = int(time.time())
        header = {"alg": "RS256", "typ": "JWT"}
        if self.key_id:
            header["kid"] = self.key_id
        claims = {
            "iss": self.client_email,
            "scope": OAUTH_SCOPE,
            "aud": self.token_uri,
            "iat": now,
            "exp": now + 3600,
        }
        unsigned = b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
        unsigned += "." + b64url(json.dumps(claims, separators=(",", ":")).encode("utf-8"))
        signature = rsa_sign_sha256(unsigned.encode("ascii"), self.modulus, self.private_exponent)
        return unsigned + "." + b64url(signature)

    def _refresh(self):
        form = urllib.parse.urlencode({
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": self._build_assertion(),
        }).encode("ascii")
        request = urllib.request.Request(
            self.token_uri,
            data=form,
            method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        with self.opener.open(request, timeout=30) as response:
            payload = json.loads(response.read().decode("utf-8"))
        access_token = payload.get("access_token")
        if not access_token:
            raise RuntimeError("token endpoint returned no access_token")
        try:
            expires_in = int(payload.get("expires_in") or 3600)
        except (TypeError, ValueError):
            expires_in = 3600
        self._access_token = str(access_token)
        self._expires_at = time.time() + max(expires_in, 60)
        return self._access_token

    def get(self, force=False):
        with self._lock:
            if not force and self._access_token and time.time() < self._expires_at - 120:
                return self._access_token
            return self._refresh()


def build_upstream_base(project, location):
    if location == "global":
        host = "aiplatform.googleapis.com"
    elif location in ("us", "eu"):
        host = f"aiplatform.{location}.rep.googleapis.com"
    else:
        host = f"{location}-aiplatform.googleapis.com"
    project_part = urllib.parse.quote(project, safe="")
    location_part = urllib.parse.quote(location, safe="")
    return f"https://{host}/v1beta1/projects/{project_part}/locations/{location_part}/endpoints/openapi"


def apply_thinking_config(body):
    effort = body.get("reasoning_effort")
    effort_str = str(effort).strip().lower() if effort is not None else ""
    thinking = body.get("thinking")
    thinking_disabled = isinstance(thinking, dict) and str(thinking.get("type") or "").strip().lower() in ("disabled", "none", "off")
    google = body.get("google")
    has_config = isinstance(google, dict) and "thinking_config" in google
    if effort_str in DISABLE_THINKING_EFFORTS or thinking_disabled:
        body.pop("reasoning_effort", None)
        if not has_config:
            body["google"] = {"thinking_config": {"thinking_budget": 0}}
        return True
    level = THINKING_LEVELS.get(effort_str)
    if level and not has_config:
        body.pop("reasoning_effort", None)
        body["google"] = {"thinking_config": {"thinking_level": level, "include_thoughts": True}}
        return True
    return False


def is_thought_delta(delta):
    extra = delta.get("extra_content")
    if not isinstance(extra, dict):
        return False
    google = extra.get("google")
    return isinstance(google, dict) and google.get("thought") is True


def convert_thought_deltas(payload):
    choices = payload.get("choices")
    if not isinstance(choices, list):
        return False
    changed = False
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        delta = choice.get("delta")
        if not isinstance(delta, dict) or not is_thought_delta(delta):
            continue
        content = delta.get("content")
        if isinstance(content, str) and content:
            existing = delta.get("reasoning_content")
            delta["reasoning_content"] = (existing if isinstance(existing, str) else "") + content
            delta.pop("content", None)
            changed = True
        extra = delta.get("extra_content")
        google = extra.get("google") if isinstance(extra, dict) else None
        if isinstance(google, dict):
            google.pop("thought", None)
            if not google:
                extra.pop("google", None)
            if not extra:
                delta.pop("extra_content", None)
    return changed


def extract_thought_signature(tool_call):
    if not isinstance(tool_call, dict):
        return ""
    extra = tool_call.get("extra_content")
    if not isinstance(extra, dict):
        return ""
    google = extra.get("google")
    if not isinstance(google, dict):
        return ""
    signature = google.get("thought_signature")
    return signature if isinstance(signature, str) and signature else ""


class ThoughtSignatureCache:
    def __init__(self, max_entries=4096, cache_file=CACHE_FILE):
        self._lock = threading.Lock()
        self._entries = collections.OrderedDict()
        self._max_entries = max_entries
        self._cache_file = cache_file
        self._last_valid_signature = ""
        self._load_disk()

    def _load_disk(self):
        if not os.path.isfile(self._cache_file):
            return
        try:
            with open(self._cache_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                self._last_valid_signature = str(data.get("__last_valid__") or "")
                entries = data.get("entries") or {}
                if isinstance(entries, dict):
                    for k, v in entries.items():
                        if isinstance(k, str) and isinstance(v, str) and k and v:
                            self._entries[k] = v
        except Exception:
            pass

    def _save_disk(self):
        try:
            temp = self._cache_file + ".tmp"
            with open(temp, "w", encoding="utf-8") as f:
                json.dump({"__last_valid__": self._last_valid_signature, "entries": dict(list(self._entries.items())[-300:])}, f)
            os.replace(temp, self._cache_file)
        except Exception:
            pass

    def remember(self, tool_call_id, signature):
        if not isinstance(signature, str) or not signature:
            return
        with self._lock:
            self._last_valid_signature = signature
            if isinstance(tool_call_id, str) and tool_call_id:
                self._entries[tool_call_id] = signature
                self._entries.move_to_end(tool_call_id)
                while len(self._entries) > self._max_entries:
                    self._entries.popitem(last=False)
            self._save_disk()

    def get(self, tool_call_id):
        with self._lock:
            if isinstance(tool_call_id, str) and tool_call_id in self._entries:
                return self._entries[tool_call_id]
            return self._last_valid_signature


def capture_thought_signatures(payload, cache):
    choices = payload.get("choices")
    if not isinstance(choices, list):
        return
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        for key in ("delta", "message"):
            part = choice.get(key)
            if not isinstance(part, dict):
                continue
            tool_calls = part.get("tool_calls")
            if not isinstance(tool_calls, list):
                continue
            for tool_call in tool_calls:
                signature = extract_thought_signature(tool_call)
                if signature:
                    cache.remember(tool_call.get("id"), signature)


def restore_thought_signatures(body, cache):
    messages = body.get("messages")
    if not isinstance(messages, list):
        return 0
    restored = 0
    for message in messages:
        if not isinstance(message, dict):
            continue
        tool_calls = message.get("tool_calls")
        if not isinstance(tool_calls, list):
            continue
        for tool_call in tool_calls:
            if not isinstance(tool_call, dict) or extract_thought_signature(tool_call):
                continue
            signature = cache.get(tool_call.get("id"))
            if signature:
                tool_call["extra_content"] = {"google": {"thought_signature": signature}}
                restored += 1
    return restored


def normalize_error_body(raw_bytes, status_code):
    if not raw_bytes:
        return raw_bytes
    try:
        payload = json.loads(raw_bytes.decode("utf-8"))
    except Exception:
        return raw_bytes
    if isinstance(payload, list) and len(payload) > 0 and isinstance(payload[0], dict) and "error" in payload[0]:
        err_obj = payload[0]["error"]
        if isinstance(err_obj, dict):
            std_err = {
                "error": {
                    "message": err_obj.get("message") or f"Upstream error {status_code}",
                    "type": err_obj.get("status") or "upstream_error",
                    "code": err_obj.get("code") or status_code,
                }
            }
            return json.dumps(std_err, ensure_ascii=False).encode("utf-8")
    return raw_bytes


def convert_non_streaming_response(body_bytes, cache):
    try:
        payload = json.loads(body_bytes.decode("utf-8"))
    except Exception:
        return body_bytes
    if not isinstance(payload, dict):
        return body_bytes
    capture_thought_signatures(payload, cache)
    choices = payload.get("choices")
    if not isinstance(choices, list):
        return body_bytes
    changed = False
    for choice in choices:
        if not isinstance(choice, dict):
            continue
        msg = choice.get("message")
        if msg is None:
            msg = {"role": "assistant", "content": ""}
            choice["message"] = msg
            changed = True
        elif isinstance(msg, dict):
            content = msg.get("content")
            if isinstance(content, str) and THINK_OPEN_TAG in content:
                start = content.find(THINK_OPEN_TAG)
                end = content.find(THINK_CLOSE_TAG, start + len(THINK_OPEN_TAG))
                if end != -1:
                    thought_text = content[start + len(THINK_OPEN_TAG):end].strip()
                    clean_content = (content[:start] + content[end + len(THINK_CLOSE_TAG):]).strip()
                    msg["reasoning_content"] = thought_text
                    msg["content"] = clean_content
                    changed = True
    if not changed:
        return body_bytes
    return json.dumps(payload, ensure_ascii=False).encode("utf-8")


class ProxyRuntime:
    def __init__(self, token_source, upstream_base, api_key, models, timeout, opener, fallback_bases=None, retry_rounds=1):
        self.token_source = token_source
        self.upstream_base = upstream_base.rstrip("/")
        self.api_key = api_key
        self.models = models
        self.timeout = timeout
        self.opener = opener
        self.fallback_bases = [str(base).rstrip("/") for base in (fallback_bases or []) if str(base).strip()]
        self.retry_rounds = max(1, int(retry_rounds))
        self.signatures = ThoughtSignatureCache()


class ProxyHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "VertexOpenAIProxy/1.0"

    def _request_path(self):
        return urllib.parse.urlsplit(self.path).path.rstrip("/") or "/"

    def _send_bytes(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type or "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, *")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        if body:
            self.wfile.write(body)

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8")

    def _authorized(self):
        expected = self.server.runtime.api_key
        if not expected:
            return True
        header = self.headers.get("Authorization", "")
        supplied = header[7:].strip() if header.lower().startswith("bearer ") else ""
        if supplied and secrets.compare_digest(supplied, expected):
            return True
        self._send_json(401, {"error": {"message": "invalid api key", "type": "authentication_error"}})
        return False

    def _read_body(self):
        length_header = self.headers.get("Content-Length")
        if length_header is None:
            return b""
        try:
            length = int(length_header)
        except ValueError:
            return None
        if length < 0 or length > 512 * 1024 * 1024:
            return None
        return self.rfile.read(length) if length else b""

    def do_GET(self):
        path = self._request_path()
        if path == "/healthz":
            self._send_json(200, {"ok": True})
            return
        if path in ("/v1/models", "/models"):
            if not self._authorized():
                return
            data = [
                {"id": model, "object": "model", "created": 0, "owned_by": "vertex-ai"}
                for model in self.server.runtime.models
            ]
            self._send_json(200, {"object": "list", "data": data})
            return
        for prefix in ("/v1/models/", "/models/"):
            if path.startswith(prefix):
                if not self._authorized():
                    return
                model_id = urllib.parse.unquote(path[len(prefix):])
                if model_id in self.server.runtime.models:
                    self._send_json(200, {"id": model_id, "object": "model", "created": 0, "owned_by": "vertex-ai"})
                else:
                    self._send_json(404, {"error": {"message": f"The model {model_id!r} does not exist", "type": "invalid_request_error", "code": "model_not_found"}})
                return
        self._send_json(404, {"error": {"message": "not found", "type": "invalid_request_error"}})

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, *")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        path = self._request_path()
        if path not in ("/v1/chat/completions", "/chat/completions"):
            self._send_json(404, {"error": {"message": "not found", "type": "invalid_request_error"}})
            return
        if not self._authorized():
            return
        raw = self._read_body()
        if raw is None:
            self._send_json(400, {"error": {"message": "invalid Content-Length", "type": "invalid_request_error"}})
            return
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"error": {"message": "request body must be valid JSON", "type": "invalid_request_error"}})
            return
        if not isinstance(body, dict):
            self._send_json(400, {"error": {"message": "request body must be a JSON object", "type": "invalid_request_error"}})
            return
        restored = restore_thought_signatures(body, self.server.runtime.signatures)
        if restored:
            print(f"restored thought_signature for {restored} tool call(s)", file=sys.stderr, flush=True)
        model = body.get("model")
        if isinstance(model, str) and model and "/" not in model:
            body["model"] = "google/" + model
        apply_thinking_config(body)
        stream = bool(body.get("stream"))
        payload = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self._forward_chat(payload, stream)

    def _forward_chat(self, payload, stream):
        runtime = self.server.runtime
        urls = []
        for base in [runtime.upstream_base] + list(runtime.fallback_bases):
            candidate = base.rstrip("/") + "/chat/completions"
            if candidate not in urls:
                urls.append(candidate)
        try:
            token = runtime.token_source.get()
        except Exception as exc:
            self._send_json(502, {"error": {"message": f"failed to obtain Google access token: {exc}", "type": "proxy_error"}})
            return
        response = None
        refreshed_token = False
        rounds = max(1, int(runtime.retry_rounds))
        for round_index in range(rounds):
            if round_index > 0:
                time.sleep(min(float(round_index), 3.0))
            for index, url in enumerate(urls):
                attempt = 0
                while attempt < 2:
                    attempt += 1
                    request = urllib.request.Request(
                        url,
                        data=payload,
                        method="POST",
                        headers={
                            "Authorization": "Bearer " + token,
                            "Content-Type": "application/json",
                            "Accept": "text/event-stream" if stream else "application/json",
                            "User-Agent": "vertex-openai-proxy/1.0",
                        },
                    )
                    try:
                        response = runtime.opener.open(request, timeout=runtime.timeout)
                        break
                    except urllib.error.HTTPError as exc:
                        if exc.code == 401 and attempt == 1 and not refreshed_token:
                            refreshed_token = True
                            try:
                                exc.read()
                            except Exception:
                                pass
                            try:
                                token = runtime.token_source.get(force=True)
                            except Exception as refresh_exc:
                                self._send_json(502, {"error": {"message": f"failed to refresh Google access token: {refresh_exc}", "type": "proxy_error"}})
                                return
                            continue
                        try:
                            error_body = exc.read()
                        except Exception:
                            error_body = b""
                        if error_body:
                            print(f"upstream error {exc.code} [{url}]: {error_body[:300].decode('utf-8', errors='replace')}", file=sys.stderr, flush=True)
                        retryable = exc.code in (429, 503)
                        if retryable and index < len(urls) - 1:
                            print(f"endpoint {url} returned {exc.code}; trying next endpoint", file=sys.stderr, flush=True)
                            break
                        if retryable and round_index < rounds - 1:
                            print(f"all endpoints returned {exc.code}; retrying in next round", file=sys.stderr, flush=True)
                            break
                        error_body = normalize_error_body(error_body, exc.code)
                        content_type = "application/json"
                        if exc.headers is not None:
                            content_type = exc.headers.get("Content-Type", content_type) or content_type
                        self._send_bytes(exc.code, error_body, content_type)
                        return
                    except Exception as exc:
                        self._send_json(502, {"error": {"message": f"upstream request failed: {exc}", "type": "proxy_error"}})
                        return
                    if response is not None:
                        break
                if response is not None:
                    break
            if response is not None:
                break
        if response is None:
            self._send_json(502, {"error": {"message": "upstream request failed after retries", "type": "proxy_error"}})
            return
        with response:
            status = response.status if hasattr(response, "status") else response.getcode()
            content_type = response.headers.get("Content-Type", "application/json") if response.headers else "application/json"
            if stream and status == 200:
                self.send_response(status)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Requested-With, *")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                pending = b""
                try:
                    while True:
                        chunk = response.read1(65536)
                        if not chunk:
                            break
                        pending += chunk
                        while b"\n" in pending:
                            line, pending = pending.split(b"\n", 1)
                            self.wfile.write(self._process_sse_line(line, runtime) + b"\n")
                            self.wfile.flush()
                    if pending:
                        self.wfile.write(self._process_sse_line(pending, runtime))
                        self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                return
            try:
                body = response.read()
            except Exception as exc:
                self._send_json(502, {"error": {"message": f"failed to read upstream response: {exc}", "type": "proxy_error"}})
                return
            if status == 200:
                body = convert_non_streaming_response(body, runtime.signatures)
            elif status >= 400 and body:
                print(f"upstream error {status}: {body[:500].decode('utf-8', errors='replace')}", file=sys.stderr, flush=True)
                body = normalize_error_body(body, status)
            self._send_bytes(status, body, content_type)

    def _process_sse_line(self, line, runtime):
        stripped = line.strip()
        if not stripped.startswith(b"data:"):
            return line
        data = stripped[5:].strip()
        if not data or data == b"[DONE]":
            return line
        if b'"thought"' not in data and b'"thought_signature"' not in data:
            return line
        try:
            payload = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return line
        if not isinstance(payload, dict):
            return line
        capture_thought_signatures(payload, runtime.signatures)
        if not convert_thought_deltas(payload):
            return line
        return b"data: " + json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


class ProxyServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    if len(sys.argv) > 1:
        print("note: command line arguments are ignored; edit CONFIG at the top of this script instead.", file=sys.stderr)
    service_account_path = str(CONFIG.get("service_account") or "")
    if not service_account_path or not os.path.isfile(service_account_path):
        print(f"error: service account JSON not found: {service_account_path}", file=sys.stderr)
        print("hint: set CONFIG['service_account'] at the top of this script", file=sys.stderr)
        return 2
    try:
        proxy_url = normalize_proxy(str(CONFIG.get("proxy") or ""))
        opener = build_proxy_opener(proxy_url)
        token_source = TokenSource(service_account_path, opener)
    except Exception as exc:
        print(f"error: failed to load service account: {exc}", file=sys.stderr)
        return 2
    project = str(CONFIG.get("project") or "").strip() or token_source.project_id
    if not project:
        print("error: CONFIG['project'] is empty and the service account JSON has no project_id", file=sys.stderr)
        return 2
    location = str(CONFIG.get("location") or "").strip() or "global"
    custom_upstream = str(CONFIG.get("upstream_base") or "").strip()
    upstream_base = custom_upstream or build_upstream_base(project, location)
    fallback_bases = []
    if not custom_upstream:
        raw_fallback = CONFIG.get("fallback_locations") or []
        if isinstance(raw_fallback, str):
            raw_fallback = raw_fallback.split(",")
        for item in raw_fallback:
            fallback_location = str(item).strip()
            if not fallback_location:
                continue
            base = build_upstream_base(project, fallback_location)
            if base != upstream_base and base not in fallback_bases:
                fallback_bases.append(base)
    try:
        retry_rounds = max(1, int(CONFIG.get("retry_rounds") or 1))
    except (TypeError, ValueError):
        retry_rounds = 1
    raw_models = CONFIG.get("models") or []
    if isinstance(raw_models, str):
        raw_models = raw_models.split(",")
    models = [str(item).strip() for item in raw_models if str(item).strip()]
    if not models:
        print("error: CONFIG['models'] must contain at least one model ID", file=sys.stderr)
        return 2
    host = str(CONFIG.get("host") or "127.0.0.1")
    try:
        port = int(CONFIG.get("port") or 8787)
    except (TypeError, ValueError):
        print("error: CONFIG['port'] must be an integer", file=sys.stderr)
        return 2
    try:
        timeout = float(CONFIG.get("timeout") or 600.0)
    except (TypeError, ValueError):
        print("error: CONFIG['timeout'] must be a number", file=sys.stderr)
        return 2
    api_key = str(CONFIG.get("api_key") or "")
    runtime = ProxyRuntime(token_source, upstream_base, api_key, models, timeout, opener, fallback_bases=fallback_bases, retry_rounds=retry_rounds)
    try:
        server = ProxyServer((host, port), ProxyHandler)
    except OSError as exc:
        print(f"error: failed to bind {host}:{port}: {exc}", file=sys.stderr)
        return 1
    server.runtime = runtime
    print(f"vertex-openai-proxy listening on http://{host}:{port}/v1", flush=True)
    print(f"  project={project} location={location} upstream={upstream_base}", flush=True)
    print(f"  fallbacks={','.join(fallback_bases) or 'none'} retry_rounds={retry_rounds}", flush=True)
    print(f"  model_id={models[0]} api_key={'configured' if api_key else 'any non-empty value'} proxy={proxy_url or 'direct'} timeout={timeout:g}s", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
