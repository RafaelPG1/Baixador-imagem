"""Servidor HTTP que imita o Ollama (/api/tags, /api/ps, /api/chat, /api/generate) para os testes."""
import http.server
import json
import threading
import time

MARCA = "\n\n\n"   # o texto a traduzir vem depois disto no prompt


def linhas_do_prompt(prompt):
    return [l for l in prompt.split(MARCA, 1)[1].split("\n") if l.strip()]


class _H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, obj):
        b = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        try:
            self.wfile.write(b)
        except (BrokenPipeError, ConnectionResetError):   # cliente desistiu (timeout): normal nos testes
            pass

    def do_GET(self):
        s = self.server.estado
        if self.path == "/api/tags":
            return self._send(s.status_tags, {"models": [{"name": m} for m in s.modelos]} if s.status_tags == 200 else {})
        if self.path == "/api/ps":
            return self._send(200, {"models": [{"name": m, "size": 3_300_000_000} for m in s.modelos]})
        self._send(404, {})

    def do_POST(self):
        s = self.server.estado
        corpo = json.loads(self.rfile.read(int(self.headers["Content-Length"])).decode("utf-8"))
        s.requisicoes.append((self.path, corpo))
        if self.path == "/api/generate":
            return self._send(200, {})
        if self.path == "/api/chat":
            s.chamadas += 1
            if s.atraso:
                time.sleep(s.atraso)
            if s.status_chat != 200:
                return self._send(s.status_chat, {})
            texto = s.responder(corpo["messages"][0]["content"], s.chamadas)
            return self._send(200, {"message": {"role": "assistant", "content": texto},
                                    "prompt_eval_count": 60, "eval_count": 25})
        self._send(404, {})


class Servidor:
    def __init__(self, responder=None, modelos=("translategemma:4b",), status_chat=200, status_tags=200, atraso=0):
        self.responder = responder or (lambda p, n: "")
        self.modelos, self.status_chat, self.status_tags, self.atraso = list(modelos), status_chat, status_tags, atraso
        self.requisicoes, self.chamadas = [], 0

    def __enter__(self):
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _H)
        self.httpd.daemon_threads = True
        self.httpd.estado = self
        self.url = "http://127.0.0.1:%d" % self.httpd.server_address[1]
        threading.Thread(target=lambda: self.httpd.serve_forever(poll_interval=0.01), daemon=True).start()
        return self

    def __exit__(self, *a):
        self.httpd.shutdown()
        self.httpd.server_close()

    @property
    def prompts(self):
        return [c["messages"][0]["content"] for p, c in self.requisicoes if p == "/api/chat"]

    @property
    def descarregou(self):
        return any(p == "/api/generate" and c.get("keep_alive") == 0 for p, c in self.requisicoes)
