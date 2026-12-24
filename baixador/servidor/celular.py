"""Servidor SOMENTE LEITURA para o celular, na rede local (Wi-Fi de casa).

Princípios (nada aqui escreve em disco nem muda o estado do programa):
- só atende GET (e OPTIONS, só para a pré-verificação CORS do app Android); qualquer outro método recebe 405;
- exige uma chave longa e aleatória (QR code); a chave vira cookie e sai da URL (o app Android a envia em `Authorization: Bearer`);
- só aceita clientes de endereços privados/locais (10.x, 172.16-31.x, 192.168.x, 169.254.x, 127.x);
- confere o cabeçalho Host (contra DNS rebinding); além do IP local, aceita o nome `*.ts.net` configurado pelo usuário para o
  acesso privado pelo Tailscale (`tailscale serve` entrega as conexões a partir de 127.0.0.1);
- só entrega a página do leitor global, os dados de capítulo (JSON) e imagens de dentro da biblioteca, nunca por
  caminho fora dela;
- o leitor chega sem o token do notebook e sem o editor de tradução (nem os arquivos dele são entregues). A conferência da tradução
  (painel Verificação), a pesquisa e a opção de fundo do texto são as mesmas do notebook, mas só para leitura (`somenteLeitura`);
- obra privada: só com a sessão do aparelho (senha → token em `X-Privado` ou cookie `bp` HttpOnly/SameSite=Strict, 30 min); sem ela toda rota responde 404.
"""

from __future__ import annotations

import hmac
import ipaddress
import json
import re
import secrets
import shutil
import socket
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import parse_qs, quote, unquote, urlencode, urlsplit

from baixador.biblioteca import acervo as biblioteca
from baixador.biblioteca import busca, exportar, historico, privado
from baixador.traducao import config as config_traducao
from baixador.biblioteca.capitulo import dados_do_capitulo, pasta_do_capitulo
from baixador.servidor.anuncio_rede import Anunciador
from baixador.traducao.txt import txt_do_capitulo
from baixador.servidor.base import CSS, ESTATICOS_LEITOR, ESTATICOS_VERIFICACAO, JS, TIPOS_IMAGEM, ServidorSilencioso, ler_capa, ler_web, pagina_leitor

PORTA_PADRAO = 8765
TIPOS = TIPOS_IMAGEM                                      # o servidor do celular só entrega imagens da biblioteca
ESTATICOS = {
    "/estatico/base.css": ("compartilhado/base.css", CSS),
    "/estatico/diagrama.js": ("compartilhado/diagrama.js", JS),
    "/estatico/dialogo.js": ("compartilhado/dialogo.js", JS),
    "/estatico/leitura.js": ("celular/leitura.js", JS),
    "/estatico/sincronia.js": ("compartilhado/sincronia.js", JS),
    **ESTATICOS_LEITOR,
    **ESTATICOS_VERIFICACAO,                              # a conferência da tradução (só leitura: a edição não existe aqui)
}
CSP = (
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)
ORIGEM_APP = re.compile(r"^(https?://localhost(:\d{1,5})?|capacitor://localhost)$")   # origens do app Android (WebView) e de testes locais
HOST_TAILSCALE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$")
MAX_ERROS = 8
BLOQUEIO_S = 60


def chave_nova() -> str:
    return secrets.token_urlsafe(24)


def ip_local() -> Optional[str]:
    """Endereço do notebook na rede (não envia nada: só pergunta ao sistema qual interface sairia para a rede)."""
    for destino in ("10.255.255.255", "192.168.255.255"):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect((destino, 9))
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127."):
                    return ip
        except OSError:
            continue
    try:
        ip = socket.gethostbyname(socket.gethostname())
        return None if ip.startswith("127.") else ip
    except OSError:
        return None


def endereco_local(texto: str) -> bool:
    """True para IP privado/local (ou localhost). Nome de host qualquer só passa se for o do próprio computador."""
    try:
        ip = ipaddress.ip_address(texto.split("%")[0])
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local


def host_tailscale_valido(texto: str) -> bool:
    return bool(HOST_TAILSCALE.match(texto.strip().lower())) and len(texto) <= 253


def _exe_tailscale() -> Optional[str]:
    exe = shutil.which("tailscale") or shutil.which("tailscale.exe")
    if exe is None:
        for candidato in (r"C:\Program Files\Tailscale\tailscale.exe", "/usr/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
            if Path(candidato).is_file():
                return candidato
    return exe


def _tailscale_cli(exe: str, *args: str) -> Any:
    """Roda o CLI do Tailscale e devolve o JSON (dict) ou None. No Windows sem abrir janela de console."""
    extra = {"creationflags": subprocess.CREATE_NO_WINDOW} if hasattr(subprocess, "CREATE_NO_WINDOW") else {}
    try:
        saida = subprocess.run([exe, *args], capture_output=True, timeout=20, check=False, text=True, encoding="utf-8", errors="replace", **extra)
        texto = (saida.stdout or "").strip()
        inicio = texto.find("{")                        # ignora qualquer aviso impresso antes do JSON
        return json.loads(texto[inicio:]) if inicio >= 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def nome_do_status(status: Any) -> str:
    """Nome `*.ts.net` deste notebook no `tailscale status --json`: Self.DNSName; sem ele, HostName + domínio da rede (MagicDNS)."""
    if not isinstance(status, dict):
        return ""
    eu = status.get("Self") or {}
    nome = str(eu.get("DNSName") or "").rstrip(".").lower()
    if not host_tailscale_valido(nome):
        sufixo = str(((status.get("CurrentTailnet") or {}).get("MagicDNSSuffix")) or status.get("MagicDNSSuffix") or "").strip(".").lower()
        host = str(eu.get("HostName") or "").strip().lower()
        nome = f"{host}.{sufixo}" if host and sufixo else ""
    return nome if host_tailscale_valido(nome) else ""


def detectar_tailscale() -> str:
    """Nome `*.ts.net` deste notebook, perguntando ao próprio Tailscale. Tenta `status --json`; se ele não trouxer o nome, olha o
    `serve status --json` (o nome que o `serve` já usa). "" se não achar."""
    exe = _exe_tailscale()
    if exe is None:
        return ""
    nome = nome_do_status(_tailscale_cli(exe, "status", "--json"))
    if nome:
        return nome
    serve = _tailscale_cli(exe, "serve", "status", "--json") or {}
    for chave in (serve.get("Web") or {}):
        host = str(chave).rsplit(":", 1)[0].lower()
        if host_tailscale_valido(host):
            return host
    return ""


def decidir_serve(status: Dict[str, Any], host: str, porta: int) -> str:
    """Compara o `tailscale serve status --json` com a porta do programa: "ok", "ajustar" (vazio ou aponta para outra porta local) ou
    "outro" (há algo que não é só este proxy: não mexe)."""
    web = status.get("Web") or {}
    if not web and not status.get("TCP"):
        return "ajustar"
    if set(web) != {f"{host}:443"}:
        return "outro"
    tratadores = (web[f"{host}:443"] or {}).get("Handlers") or {}
    alvo = str((tratadores.get("/") or {}).get("Proxy") or "")
    m = re.fullmatch(r"http://(127\.0\.0\.1|localhost):(\d+)/?", alvo)
    if set(tratadores) != {"/"} or not m:
        return "outro"
    return "ok" if int(m.group(2)) == porta else "ajustar"


def alinhar_serve(host: str, porta: int) -> str:
    """Faz o `tailscale serve` apontar para a porta atual do programa. Devolve "ok", "ajustado", "outro" (config diferente: não mexeu) ou
    "falhou"; "" se o Tailscale não está instalado. Só troca o proxy local deste notebook; nunca desliga nem apaga outras configurações."""
    exe = _exe_tailscale()
    if exe is None:
        return ""
    try:
        saida = subprocess.run([exe, "serve", "status", "--json"], capture_output=True, timeout=8, check=False, text=True, encoding="utf-8")
        decisao = decidir_serve(json.loads(saida.stdout or "{}"), host, porta)
        if decisao != "ajustar":
            return decisao
        feito = subprocess.run([exe, "serve", "--bg", str(porta)], capture_output=True, timeout=15, check=False, text=True, encoding="utf-8")
        return "ajustado" if feito.returncode == 0 else "falhou"
    except (OSError, ValueError, subprocess.SubprocessError):
        return "falhou"


def host_aceito(cabecalho: str, extras: Any = ()) -> bool:
    host = cabecalho.strip().lower()
    if host.startswith("["):                              # [::1]:porta
        nome = host[1:].split("]")[0]
    else:
        nome = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    if nome in ("localhost", socket.gethostname().lower(), socket.gethostname().lower() + ".local") or nome in extras:
        return True
    return endereco_local(nome)


class _Manipulador(BaseHTTPRequestHandler):
    server_version = "Leitura"
    protocol_version = "HTTP/1.1"
    timeout = 30          # conexão ociosa (celular que dormiu) é encerrada em vez de prender uma thread para sempre

    def log_message(self, *_args) -> None:
        pass

    # ---- resposta
    def _enviar(self, status: int, tipo: str, corpo: bytes, cache: str = "no-store", extras: Optional[Dict[str, str]] = None) -> None:
        try:
            self.send_response(status)
            for k, v in (extras or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Type", tipo)
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self._cabecalhos_cors()
            if self.close_connection:                      # avisa o cliente: sem isso ele tenta reusar a conexão e toma um reset
                self.send_header("Connection", "close")
            if tipo.startswith("text/html"):
                self.send_header("Content-Security-Policy", CSP)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(corpo)
        except (ConnectionError, TimeoutError):
            pass

    def _cabecalhos_cors(self) -> None:
        """O app Android carrega de https://localhost e fala com este servidor (outra origem): libera só essas origens."""
        origem = self.headers.get("Origin", "")
        if origem and ORIGEM_APP.match(origem):
            self.send_header("Access-Control-Allow-Origin", origem)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "Content-Disposition, Content-Length")

    def _json(self, status: int, objeto: Any, extras: Optional[Dict[str, str]] = None) -> None:
        objeto = privado.limpar(self.server.raiz, objeto, liberado=self._priv())  # type: ignore[attr-defined]   # obra privada só aparece para o aparelho que abriu o modo privado
        self._enviar(status, "application/json; charset=utf-8", json.dumps(objeto).encode("utf-8"), extras=extras)

    def _pagina_erro(self, status: int, texto: str) -> None:
        corpo = (
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>Leitura</title><body style="font:16px system-ui;margin:2rem;color:#222"><h1 style="font-size:1.25rem">{texto}</h1>'
            "<p>Abra o QR code que aparece na aba “Celular” do programa, no notebook.</p></body>"
        ).encode("utf-8")
        self._enviar(status, "text/html; charset=utf-8", corpo)

    # ---- métodos de escrita: nenhum existe
    def _recusar(self) -> None:
        self.close_connection = True
        self._enviar(405, "application/json; charset=utf-8", b'{"erro":"Somente leitura."}', extras={"Allow": "GET, HEAD"})

    do_PUT = do_DELETE = do_PATCH = _recusar  # type: ignore[assignment]

    def _priv(self) -> bool:
        """Este aparelho abriu a área privada? Token do cabeçalho X-Privado (app) ou do cookie `bp` (página web), ambos dados por
        /api/app/privado/abrir. O cookie existe porque imagens e navegação não conseguem mandar cabeçalho; sem a chave do QR ele não vale nada."""
        return privado.token_valido(self._token_privado())

    def _token_privado(self) -> str:
        token = self.headers.get("X-Privado", "")
        if token:
            return token
        for parte in self.headers.get("Cookie", "").split(";"):
            nome, _, valor = parte.strip().partition("=")
            if nome == "bp":
                return valor.strip().strip('"')
        return ""

    def _corpo_json(self) -> Optional[Dict[str, Any]]:
        try:
            tamanho = int(self.headers.get("Content-Length", "0"))
            if not 0 < tamanho <= 1048576:
                raise ValueError
            dados = json.loads(self.rfile.read(tamanho))
            if not isinstance(dados, dict):
                raise ValueError
            return dados
        except (ValueError, OSError):
            self.close_connection = True
            self._json(400, {"erro": "Pedido inválido."})
            return None

    def _privado(self, caminho: str, dados: Dict[str, Any]) -> None:
        """/api/app/privado[/abrir|/fechar]: senha do .env → token só deste aparelho; o notebook aberto não abre o celular."""
        token = self._token_privado()
        if caminho.endswith("/abrir"):
            novo, motivo = privado.abrir_celular(str(dados.get("senha", ""))[:200])
            if not novo:
                return self._json(200, {"ok": False, "erro": motivo})
            restante = privado.restante_token(novo)
            cookie = f"bp={novo}; Path=/; HttpOnly; SameSite=Strict; Max-Age={restante}"
            return self._json(200, {"ok": True, "token": novo, "restante": restante}, extras={"Set-Cookie": cookie})   # 200: o app trata 401/403 como "chave/endereço recusado"
        if caminho.endswith("/fechar"):
            privado.fechar_celular(token)
            return self._json(200, {"ok": True}, extras={"Set-Cookie": "bp=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"})
        self._json(200, {"configurado": privado.configurado(), "aberto": privado.token_valido(token), "restante": privado.restante_token(token)})

    def do_POST(self) -> None:
        """Escritas aceitas: /api/app/sincronia (histórico de leitura do aparelho), /api/app/privado/{abrir,fechar} e /api/app/comandos[/cancelar]
        (pedidos de tarefa ao notebook: `servidor.comandos` valida e executa). Exigem a chave; não tocam em arquivo da biblioteca."""
        partes = urlsplit(self.path)
        if partes.path not in ("/api/app/sincronia", "/api/app/privado/abrir", "/api/app/privado/fechar", "/api/app/comandos", "/api/app/comandos/cancelar"):
            return self._recusar()
        if self._liberado(parse_qs(partes.query)) is None:
            return
        if partes.path.startswith("/api/app/comandos"):
            gerente = self.server.comandos  # type: ignore[attr-defined]
            if gerente is None:
                return self._json(503, {"erro": "O notebook ainda não está pronto para receber comandos."})
            dados = self._corpo_json()
            if dados is None:
                return None
            if partes.path.endswith("/cancelar"):
                status, saida = gerente.cancelar(str(dados.get("id", "")), self._priv())
            else:
                status, saida = gerente.enviar(dados, self._priv())
            return self._json(status, saida)
        if partes.path.startswith("/api/app/privado"):
            dados = self._corpo_json()
            return None if dados is None else self._privado(partes.path, dados)
        try:
            tamanho = int(self.headers.get("Content-Length", "0"))
            if not 0 < tamanho <= 1048576:
                raise ValueError
            dados = json.loads(self.rfile.read(tamanho))
        except (ValueError, OSError):
            self.close_connection = True
            return self._json(400, {"erro": "Histórico inválido."})
        raiz = self.server.raiz  # type: ignore[attr-defined]
        self._json(200, historico.mesclar(dados, lambda rel: pasta_do_capitulo(raiz, rel) if isinstance(rel, str) else None))

    def do_OPTIONS(self) -> None:
        """Pré-verificação CORS do app Android (não carrega dados nem exige chave); de qualquer outra origem, 405."""
        origem = self.headers.get("Origin", "")
        if not (origem and ORIGEM_APP.match(origem)) or not self.headers.get("Access-Control-Request-Method"):
            return self._recusar()
        try:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", origem)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Privado")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()
        except (ConnectionError, TimeoutError):
            pass

    # ---- autenticação
    def _chave_do_cookie(self) -> str:
        """Lê só o cookie `bk`. Leitura manual: outros cookies do mesmo IP (outras portas compartilham cookies) com
        valores fora do padrão fariam o `SimpleCookie` descartar o cabeçalho inteiro, inclusive a nossa chave."""
        for parte in self.headers.get("Cookie", "").split(";"):
            nome, _, valor = parte.strip().partition("=")
            if nome == "bk":
                return valor.strip().strip('"')
        return ""

    def _liberado(self, consulta: Dict[str, List[str]]) -> Optional[Dict[str, str]]:
        """None = negado (já respondeu). Dict = cabeçalhos extras (cookie novo) para a resposta."""
        servidor: ServidorCelular = self.server  # type: ignore[assignment]
        cliente = self.client_address[0]
        if not endereco_local(cliente) or not host_aceito(self.headers.get("Host", ""), servidor.hosts_extras):
            self._pagina_erro(403, "Acesso negado")
            return None
        if servidor.bloqueado(cliente):
            self._pagina_erro(429, "Muitas tentativas. Aguarde um minuto.")
            return None
        chave = (consulta.get("k") or [""])[0]
        origem_cookie = False
        auth = self.headers.get("Authorization", "")
        if not chave and auth[:7].lower() == "bearer ":                 # app Android: a chave vai no cabeçalho, nunca na URL
            chave = auth[7:].strip()
            origem_cookie = True                                         # (não cria cookie)
        if not chave:
            chave = self._chave_do_cookie()
            origem_cookie = True
        if not chave or not hmac.compare_digest(chave.encode(), servidor.chave.encode()):
            if chave:
                servidor.registrar_erro(cliente)
            self._pagina_erro(401, "Chave inválida ou ausente")
            return None
        return {} if origem_cookie else {"Set-Cookie": f"bk={chave}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000"}

    # ---- rotas (todas GET)
    def _pagina_leitor(self) -> bytes:
        """O leitor com a chave deste acesso (já conferida) numa <meta>: o script a põe no endereço da barra para o link ser compartilhável."""
        servidor: ServidorCelular = self.server  # type: ignore[assignment]
        return pagina_leitor(f'<meta name="baixador-chave" content="{servidor.chave}">'.encode())

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        servidor: ServidorCelular = self.server  # type: ignore[assignment]
        partes = urlsplit(self.path)
        consulta = parse_qs(partes.query)
        extras = self._liberado(consulta)
        if extras is None:
            return
        caminho = partes.path
        if "k" in consulta and caminho == "/":
            # Página inicial aberta pelo QR: responde direto (sem redirecionar), já com o cookie. A chave sai da barra
            # de endereço por script. Um redirecionamento aqui dependia de o cookie voltar na requisição seguinte.
            corpo = ler_web("celular/leitura.html").replace(
                b"</head>", b"<script>history.replaceState(null,'','/')</script></head>", 1)
            return self._enviar(200, "text/html; charset=utf-8", corpo, extras=extras)
        if "k" in consulta and caminho == "/leitor":
            # Endereço de leitura compartilhável: abre direto (com a chave da própria URL), sem tirá-la da barra, para que copiar e colar
            # em outra aba/aparelho da mesma rede funcione. Continua valendo o resto da segurança (IP local, Host, limite de erros, troca de chave).
            return self._enviar(200, "text/html; charset=utf-8", self._pagina_leitor(), extras=extras)
        if "k" in consulta and not caminho.startswith("/api/"):   # páginas: tira a chave do endereço (a API responde direto)
            resto = {k: v for k, v in consulta.items() if k != "k"}
            destino = caminho + (("?" + urlencode(resto, doseq=True)) if resto else "")
            self.close_connection = True
            return self._enviar(303, "text/plain; charset=utf-8", b"", extras={**extras, "Location": destino})

        if caminho == "/api/app/privado":
            return self._privado(caminho, {})
        if privado.pedido_oculto(servidor.raiz, {k: (v if k in ("rel", "rels") else v[0]) for k, v in consulta.items() if v}, liberado=self._priv()):
            return self._json(404, {"erro": "Não encontrado."})
        if caminho == "/":
            return self._enviar(200, "text/html; charset=utf-8", ler_web("celular/leitura.html"))
        if caminho in ESTATICOS:
            nome, tipo = ESTATICOS[caminho]
            return self._enviar(200, tipo, ler_web(nome), cache="no-cache")
        if caminho == "/leitor":                               # o leitor global: a mesma página para qualquer capítulo
            return self._enviar(200, "text/html; charset=utf-8", self._pagina_leitor())
        if caminho == "/api/leitura":
            dados = dados_do_capitulo(servidor.raiz, (consulta.get("c") or [""])[0])   # leitura do usuário: só a tradução pronta; conferência/verificação é do notebook
            if dados is None:
                return self._json(404, {"erro": "Capítulo não encontrado."})
            return self._json(200, {**dados, "base": "/ler/" + "/".join(quote(p) for p in dados["rel"].split("/")) + "/"})
        if caminho == "/api/capa":                             # capa da obra (imagem), pela pasta da obra
            achada = ler_capa(servidor.raiz, (consulta.get("p") or [""])[0])
            if achada is None:
                return self._json(404, {"erro": "Sem capa."})
            return self._enviar(200, achada[1], achada[0], cache="private, max-age=300")
        if caminho == "/api/app/ping":                         # o app testa a conexão e a chave
            return self._json(200, {"ok": True, "api": 2, "comandos": self.server.comandos is not None})      # barato de propósito: não varre a biblioteca (a lista vem de /api/biblioteca)
        if caminho == "/api/app/comandos":                     # o que o notebook está fazendo + estado dos comandos do celular
            if servidor.comandos is None:
                return self._json(503, {"erro": "O notebook ainda não está pronto para receber comandos."})
            return self._json(200, servidor.comandos.estado(self._priv()))
        if caminho == "/api/app/txt":                          # TXT de tradução concluída (?rel=…, &original=1 junta o original); a obra privada já foi barrada acima
            achado = txt_do_capitulo(servidor.raiz, (consulta.get("rel") or [""])[0], (consulta.get("original") or [""])[0] == "1")
            if achado is None:
                return self._json(404, {"erro": "Tradução concluída não encontrada para este capítulo."})
            nome, texto = achado
            return self._enviar(200, "text/plain; charset=utf-8", texto.encode("utf-8"), extras={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(nome)}"})
        if caminho == "/api/app/exportar":                     # ZIP de capítulos escolhidos (?rel=… repetível) ou de uma obra (?obra=)
            rels, obra = consulta.get("rel", []), (consulta.get("obra") or [""])[0]
            if not (rels or obra):
                return self._json(400, {"erro": "Escolha capítulos (rel=) ou uma obra (obra=)."})
            pronto = exportar.zip_temporario(servidor.raiz, rels, obra, (consulta.get("compacto") or [""])[0] == "1", self._priv())
            if pronto is None:
                return self._json(404, {"erro": "Nenhum capítulo encontrado."})
            arquivo, tamanho, nome = pronto
            with arquivo:
                return exportar.transmitir(self, arquivo, tamanho, nome)
        if caminho == "/api/app/atualizacao":                  # o app pergunta se há APK novo (o notebook consulta o GitHub)
            if servidor.atualizador is None:
                return self._json(200, {"disponivel": False, "motivo": "Atualização não configurada neste notebook."})
            return self._json(200, servidor.atualizador.para_o_app())
        if caminho == "/api/app/apk":                          # o APK da última release (baixado do GitHub pelo notebook, uma vez)
            if servidor.atualizador is None:
                return self._json(404, {"erro": "Atualização não configurada neste notebook."})
            apk, motivo = servidor.atualizador.arquivo_apk()
            if apk is None:
                return self._json(502, {"erro": motivo})
            try:
                with open(apk, "rb") as arquivo:
                    return exportar.transmitir(self, arquivo, apk.stat().st_size, "BaixadorLeitor.apk",
                                               tipo="application/vnd.android.package-archive")
            except OSError:
                return self._json(404, {"erro": "APK indisponível."})
        if caminho == "/api/biblioteca":
            return self._json(200, biblioteca.listar(servidor.raiz, liberado=self._priv()))
        if caminho == "/api/traducao/config":                  # só o que a leitura usa (o fundo atrás do texto); motor e modelo ficam no notebook
            return self._json(200, {"fundo_texto": config_traducao.ler().get("fundo_texto", True)})
        if caminho == "/api/busca":                            # pesquisa no texto traduzido, igual à da biblioteca (obra privada só para quem abriu o modo privado)
            q = (consulta.get("q") or [""])[0][:200]
            obra = (consulta.get("obra") or [""])[0] or None
            if len(q.strip()) < 2:
                return self._json(200, {"resultados": []})
            caps = busca.todos(servidor.raiz)
            busca.sincronizar(servidor.raiz, caps)
            nomes = {c["rel"]: c.get("rotulo") for c in caps}
            return self._json(200, {"resultados": [{**r, "rotulo": nomes.get(r["rel"]) or r["rel"]} for r in busca.pesquisar(q, obra)]})
        if caminho == "/api/versao":
            return self._json(200, {"versao": biblioteca.versao(servidor.raiz)})
        if caminho.startswith("/ler/"):
            return self._servir_arquivo(caminho[len("/ler/"):])
        self._json(404, {"erro": "Endereço desconhecido."})

    def _servir_arquivo(self, relativo: str) -> None:
        servidor: ServidorCelular = self.server  # type: ignore[assignment]
        try:
            raiz = servidor.raiz.resolve(strict=True)
            alvo = (raiz / unquote(relativo).lstrip("/\\")).resolve(strict=True)
        except (OSError, ValueError, RuntimeError):
            return self._json(404, {"erro": "Arquivo não encontrado."})
        tipo = TIPOS.get(alvo.suffix.lower())
        if privado.menciona(raiz, [str(alvo.relative_to(raiz)) if alvo.is_relative_to(raiz) else ""], liberado=self._priv()):
            return self._json(404, {"erro": "Arquivo não encontrado."})
        if (
            tipo is None or not alvo.is_file() or alvo.name.startswith(".")
            or alvo == raiz or not alvo.is_relative_to(raiz)
        ):
            return self._json(404, {"erro": "Arquivo não encontrado."})
        try:
            corpo = alvo.read_bytes()
        except OSError:
            return self._json(404, {"erro": "Arquivo não encontrado."})
        self._enviar(200, tipo, corpo, cache="private, max-age=300")


class ServidorCelular(ServidorSilencioso):
    allow_reuse_address = False

    def __init__(self, raiz: Path, chave: str, porta: int = PORTA_PADRAO, endereco: str = "0.0.0.0"):
        self.raiz = Path(raiz)
        self.chave = chave
        self.comandos: Any = None                              # servidor.comandos.GerenteComandos (pedidos do app); None até o notebook ligar
        self.atualizador: Any = None                           # atualização do app (atualizacao.Atualizador), se houver
        self.hosts_extras: set = set()                         # nomes aceitos além do IP local (ex.: o *.ts.net do Tailscale)
        self._erros: Dict[str, List[float]] = {}
        self._trava = threading.Lock()
        super().__init__((endereco, porta), _Manipulador)

    @property
    def porta(self) -> int:
        return self.server_address[1]

    def bloqueado(self, cliente: str) -> bool:
        with self._trava:
            agora = time.monotonic()
            recentes = [t for t in self._erros.get(cliente, []) if agora - t < BLOQUEIO_S]
            self._erros[cliente] = recentes
            return len(recentes) >= MAX_ERROS

    def registrar_erro(self, cliente: str) -> None:
        with self._trava:
            self._erros.setdefault(cliente, []).append(time.monotonic())


class ControleCelular:
    """Liga/desliga o servidor do celular e guarda a chave. É o único ponto que o app do notebook usa."""

    def __init__(self, raiz: Path, arquivo: Optional[Path] = None, atualizador: Any = None):
        self.raiz = Path(raiz)
        self.arquivo = arquivo
        self.atualizador = atualizador
        self.comandos: Any = None
        self._servidor: Optional[ServidorCelular] = None
        self._thread: Optional[threading.Thread] = None
        self._trava = threading.Lock()
        dados = self._ler()
        self.chave: str = dados.get("chave") or chave_nova()
        self.porta: int = PORTA_PADRAO                  # endereço estável: sempre a mesma porta (o "porta" antigo do arquivo era a de um conflito passado)
        self.serve: str = ""                            # resultado do último alinhamento do `tailscale serve` com a porta ativa
        self.porta_ativa: int = 0                       # a que está em uso agora (outra, só enquanto a preferida estiver ocupada)
        self.anunciador = Anunciador()
        self.ligar_ao_abrir: bool = bool(dados.get("ligar_ao_abrir", False))
        ts = str(dados.get("tailscale") or "").strip().lower()
        self.tailscale: str = ts if host_tailscale_valido(ts) else ""
        self.erro: str = ""
        self._gravar()

    def _ler(self) -> Dict[str, Any]:
        try:
            dados = json.loads(self.arquivo.read_text(encoding="utf-8")) if self.arquivo else {}
            return dados if isinstance(dados, dict) else {}
        except (OSError, ValueError):
            return {}

    def _gravar(self) -> None:
        if self.arquivo is None:
            return
        try:
            self.arquivo.parent.mkdir(parents=True, exist_ok=True)
            self.arquivo.write_text(
                json.dumps({"chave": self.chave, "porta": self.porta, "ligar_ao_abrir": self.ligar_ao_abrir, "tailscale": self.tailscale}, indent=2),
                encoding="utf-8",
            )
        except OSError:
            pass

    @property
    def ligado(self) -> bool:
        return self._servidor is not None

    def ligar(self, lembrar: Optional[bool] = None) -> None:
        with self._trava:
            if lembrar is not None:
                self.ligar_ao_abrir = lembrar
            if self._servidor is None:
                self.erro = ""
                servidor = None
                for porta in (self.porta, 0):               # se a porta preferida estiver ocupada, usa outra livre
                    try:
                        servidor = ServidorCelular(self.raiz, self.chave, porta)
                        break
                    except OSError as erro:
                        self.erro = f"A porta {porta} não está disponível ({erro.strerror or erro})."
                if servidor is None:
                    raise RuntimeError(self.erro or "Não foi possível ligar o acesso do celular.")
                self.erro = ""
                self.porta_ativa = servidor.porta           # não sobrescreve a preferida: no próximo uso volta à porta de sempre
                servidor.atualizador = self.atualizador
                servidor.comandos = self.comandos
                self._servidor = servidor
                servidor.hosts_extras = self._hosts_extras()
                threading.Thread(target=self._anunciar, name="anuncio-mdns", daemon=True).start()   # o mDNS leva ~1,5 s: não segura a abertura
                self._thread = threading.Thread(target=servidor.serve_forever, daemon=True, kwargs={"poll_interval": 0.3})
                self._thread.start()
            self._gravar()
        self._alinhar_serve()

    def definir_comandos(self, gerente: Any) -> None:
        """Liga o gerente de comandos do notebook (criado depois do servidor de controle); vale também se o acesso do celular já estiver ligado."""
        with self._trava:
            self.comandos = gerente
            if self._servidor is not None:
                self._servidor.comandos = gerente

    def _alinhar_serve(self) -> None:
        """Em segundo plano (o Tailscale pode demorar): conserta o `tailscale serve` se apontar para outra porta."""
        host, porta = self.tailscale, self.porta_ativa
        if not host or not self.ligado:
            return
        def trabalho():
            self.serve = alinhar_serve(host, porta)
        threading.Thread(target=trabalho, daemon=True).start()

    def _hosts_extras(self) -> set:
        return {h for h in (self.tailscale, self.anunciador.nome) if h}

    def _anunciar(self) -> None:
        ip = ip_local()
        servidor = self._servidor
        if ip and servidor is not None:
            self.anunciador.iniciar(ip, self.porta_ativa)
            if self._servidor is not servidor:             # foi desligado enquanto anunciava
                self.anunciador.parar()
                return
        if self._servidor is not None:
            self._servidor.hosts_extras = self._hosts_extras()

    def desligar(self, lembrar: Optional[bool] = None) -> None:
        with self._trava:
            if lembrar is not None:
                self.ligar_ao_abrir = lembrar
            servidor, self._servidor = self._servidor, None
            self.anunciador.parar()
            if servidor is not None:
                servidor.shutdown()
                servidor.server_close()
            self._gravar()

    def definir_tailscale(self, host: str) -> None:
        """Guarda o nome `*.ts.net` deste notebook ("" apaga). Só aceita nomes de verdade do Tailscale."""
        host = (host or "").strip().lower().rstrip(".")
        if host.startswith("https://"):
            host = host[len("https://"):].split("/")[0]
        if host and not host_tailscale_valido(host):
            raise ValueError("Use o nome completo do Tailscale, terminado em .ts.net (ex.: notebook.tail1234.ts.net).")
        with self._trava:
            self.tailscale = host
            if self._servidor is not None:
                self._servidor.hosts_extras = self._hosts_extras()
            self._gravar()
        self._alinhar_serve()

    def trocar_chave(self) -> None:
        """Gera outra chave: o QR antigo e os celulares já autorizados (cookie) deixam de funcionar na hora."""
        with self._trava:
            self.chave = chave_nova()
            if self._servidor is not None:
                self._servidor.chave = self.chave
            self._gravar()

    def estado(self) -> Dict[str, Any]:
        ip = ip_local()
        if self.ligado and self.anunciador.nome and ip and ip != self.anunciador.ip:   # trocou de rede/IP: anuncia de novo
            with self._trava:
                self._anunciar()
        porta = self.porta_ativa if self.ligado else self.porta
        nome = self.anunciador.nome if self.ligado else ""
        url_ip = f"http://{ip}:{porta}/?k={self.chave}" if (ip and self.ligado) else ""
        url = f"http://{nome}:{porta}/?k={self.chave}" if nome else url_ip       # endereço principal (QR/cópia): o nome; o IP só se o nome não existir
        return {
            "ligado": self.ligado, "ip": ip, "porta": porta, "url": url, "url_ip": url_ip, "nome_rede": nome, "nome_erro": self.anunciador.erro if self.ligado else "",
            "erro": self.erro,
            "ligar_ao_abrir": self.ligar_ao_abrir,
            "tailscale": self.tailscale,
            "url_app": f"https://{self.tailscale}/?k={self.chave}" if (self.tailscale and self.ligado) else "",
            "comando_tailscale": f"tailscale serve --bg {porta}",
            "serve": self.serve,
        }
