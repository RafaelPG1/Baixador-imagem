"""App do notebook: servidor local com as telas Baixar, Biblioteca e Celular.

Como funciona: um servidor HTTP mínimo (biblioteca padrão) escuta SÓ em 127.0.0.1, numa porta aleatória, e abre
a página no navegador padrão. O acesso do celular (somente leitura) é outro servidor, em `celular.py`, ligado por aqui.

Segurança do servidor local:
- só aceita conexões do próprio computador;
- todo acesso exige um token aleatório gerado a cada execução (vai na URL aberta);
- confere o cabeçalho Host (contra DNS rebinding) e o Origin dos POSTs (contra CSRF);
- só entrega imagens que o próprio programa salvou (por número, nunca por caminho);
- o texto vindo de sites (URLs, erros) é exibido sempre como texto, nunca como HTML.
"""

from __future__ import annotations

import hmac
import json
import os
import secrets
import subprocess
import threading
import sys
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import parse_qs, quote, unquote, urlsplit

from baixador.biblioteca import acervo as biblioteca
from baixador.traducao import config, edicoes, executor, idioma, legado, web_ia
from baixador.navegador import navegadores
from baixador.servidor.atualizacao_geral import AtualizacaoGeral
from baixador.servidor.comandos import GerenteComandos
from baixador.biblioteca import armazenamento, privado, capa as capa_obra, busca, estrutura, exportar, historico, lidos, lixeira, obra as dados_obra, organizacao, verificacao
from baixador.servidor.base import (
    CSS, ESTATICOS_LEITOR, ESTATICOS_VERIFICACAO, JS, ServidorSilencioso, ler_capa, ler_web, pagina_leitor, web_em_cache,
)
from baixador.servidor import celular as celular_servidor
from baixador.servidor.celular import ControleCelular
from baixador.servidor.atualizacao import Atualizador
from baixador.nucleo.erros import ErroBaixador
from baixador.configuracao import ARQUIVO_CELULAR, DADOS, PASTA_PADRAO, RAIZ, migrar_dados_antigos, migrar_pasta_biblioteca
from baixador.nucleo.imagens import pasta_do_conjunto
from baixador.biblioteca.capitulo import dados_do_capitulo, listar_imagens, pasta_do_capitulo
from baixador.navegador.manual import ESTADOS_ATIVOS, SessaoManual
from baixador.traducao.executor import ErroTraducao, TarefaTraducao
from baixador.traducao.gerenciador import GerenciadorTraducao
from baixador.traducao.google import navegador as google_nav
from baixador.traducao.google.tarefa import TarefaGoogle

PAGINA = "notebook/app.html"
ESTATICOS = {
    "/estatico/base.css": ("compartilhado/base.css", CSS),
    "/estatico/dialogo.js": ("compartilhado/dialogo.js", JS),
    "/estatico/diagrama.js": ("compartilhado/diagrama.js", JS),
    "/estatico/qrcode.js": ("compartilhado/qrcode.js", JS),
    "/estatico/comum.js": ("notebook/comum.js", JS),
    "/estatico/baixar.js": ("notebook/baixar.js", JS),
    "/estatico/traducoes.js": ("notebook/traducoes.js", JS),
    "/estatico/webia.js": ("notebook/webia.js", JS),
    "/estatico/busca.js": ("notebook/busca.js", JS),
    "/estatico/idioma.js": ("notebook/idioma.js", JS),
    "/estatico/privado.js": ("notebook/privado.js", JS),
    "/estatico/armazenamento.js": ("notebook/armazenamento.js", JS),
    "/estatico/biblioteca.js": ("notebook/biblioteca.js", JS),
    "/estatico/celular.js": ("notebook/celular.js", JS),
    "/estatico/atualizacoes.js": ("notebook/atualizacoes.js", JS),
    "/estatico/limpeza.js": ("notebook/limpeza.js", JS),
    **ESTATICOS_LEITOR,
    **ESTATICOS_VERIFICACAO,
}
TIPOS_IMAGEM = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
}
MAX_CORPO = 16 * 1024
TIPOS_LEITOR = {                                          # só imagens: nenhuma página HTML é entregue de dentro da biblioteca
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif", ".bmp": "image/bmp",
}
ID_BIBLIOTECA = "b"          # identificador fixo da biblioteca: imagens em /ler/b/<Obra>/<Capítulo>/<imagem>

CSP_PAGINA = (
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'none'"
)


def _abrir_no_sistema(caminho: Path) -> None:
    """Abre uma pasta no explorador de arquivos do sistema (sem passar por shell)."""
    if hasattr(os, "startfile"):  # Windows
        os.startfile(str(caminho))  # type: ignore[attr-defined]
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(caminho)])
    else:
        subprocess.Popen(["xdg-open", str(caminho)])



_TTL_AGUARDANDO = 5.0


def _aguardando_em_cache(servidor: Any) -> List[Dict[str, Any]]:
    """`aguardando_da_biblioteca` varre a biblioteca inteira no disco (≈0,2 s com 2.400 capítulos) e a tela de Traduções pergunta a cada segundo:
    isso roda ao lado da tradução e disputa CPU e disco com ela. A lista só muda quando alguém prepara ou conclui um capítulo, então 5 s de cache bastam."""
    agora = time.monotonic()
    guardado = getattr(servidor, "_aguardando_cache", None)
    if guardado is None or agora - guardado[0] >= _TTL_AGUARDANDO:
        guardado = (agora, web_ia.aguardando_da_biblioteca(servidor.raiz))
        servidor._aguardando_cache = guardado
    return guardado[1]

class Manipulador(BaseHTTPRequestHandler):
    server_version = "Baixador"
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args) -> None:  # sem log de acesso no console
        pass

    # ------------------------------------------------------------ utilidades

    def _enviar(
        self, status: int, tipo: str, corpo: bytes, cache: str = "no-store", extras: Optional[Dict[str, str]] = None
    ) -> None:
        try:
            self.send_response(status)
            for chave, valor in (extras or {}).items():
                self.send_header(chave, valor)
            self.send_header("Content-Type", tipo)
            self.send_header("Content-Length", str(len(corpo)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if self.close_connection:
                self.send_header("Connection", "close")
            if tipo.startswith("text/html"):
                self.send_header("Content-Security-Policy", CSP_PAGINA)
            self.end_headers()
            self.wfile.write(corpo)
        except (ConnectionError, TimeoutError):
            pass  # o navegador fechou a aba no meio da resposta

    def _json(self, status: int, objeto: Any) -> None:
        objeto = privado.limpar(self.server.raiz, objeto)  # type: ignore[attr-defined]   # obra privada oculta não aparece em nenhuma resposta
        self._enviar(status, "application/json; charset=utf-8", json.dumps(objeto).encode("utf-8"))

    def _rotas_privado(self, caminho: str, dados: Dict[str, Any], raiz: Path) -> bool:
        """`/api/privado[/abrir|/fechar|/marcar]`. True se tratou a rota."""
        if caminho == "/api/privado":
            self._json(200, {"configurado": privado.configurado(), "aberto": privado.aberto(), "restante": privado.restante()})
        elif caminho == "/api/privado/abrir":
            ok, motivo = privado.abrir(str(dados.get("senha", ""))[:200])
            self._json(200 if ok else 403, {"ok": True, "restante": privado.restante()} if ok else {"erro": motivo})
        elif caminho == "/api/privado/fechar":
            privado.fechar()
            self._json(200, {"ok": True})
        elif caminho == "/api/privado/marcar":             # {pasta, privado}: esconder exige senha configurada; mostrar exige o modo aberto
            quer = bool(dados.get("privado", True))
            if (quer and not privado.configurado()) or (not quer and not privado.aberto()):
                return self._negar(403, "Defina SENHA_PRIVADO no .env." if quer else "Abra o modo privado primeiro.") or True
            if not privado.marcar(raiz, str(dados.get("pasta", "")), quer):
                return self._negar(404, "Obra não encontrada.") or True
            self._json(200, {"ok": True})
        else:
            return False
        return True

    def _negar(self, status: int = 403, mensagem: str = "Acesso negado.") -> None:
        self._json(status, {"erro": mensagem})

    def _autorizado(self, consulta: Dict[str, List[str]], metodo_post: bool) -> bool:
        if self.headers.get("Host", "") not in self.server.hosts:  # type: ignore[attr-defined]
            return False
        token = (consulta.get("t") or [""])[0]
        if not hmac.compare_digest(token.encode(), self.server.token.encode()):  # type: ignore[attr-defined]
            return False
        if metodo_post:
            origem = self.headers.get("Origin")
            if origem is not None and origem not in self.server.origens:  # type: ignore[attr-defined]
                return False
        return True

    # ------------------------------------------------------------ GET

    @staticmethod
    def _conjunto_dos_dados(dados: Dict[str, Any]) -> str:
        """Caminho relativo do capítulo: 'Obra/Cap 005 - Nome' (campos novos) ou o nome simples antigo (`conjunto`)."""
        if "obra" in dados:
            return organizacao.caminho_relativo(
                str(dados.get("obra", ""))[:120], organizacao.normalizar_numero(dados.get("numero")),
                str(dados.get("titulo", ""))[:120],
            )
        return str(dados.get("conjunto", ""))[:200]

    @staticmethod
    def _capitulo_duplicado(base: Path, obra: str, numero: Any, titulo: str, url: str) -> Optional[str]:
        """Caminho do capítulo na biblioteca, se esse capítulo já foi salvo (a obra é reconhecida mesmo com o nome do site errado)."""
        if not base.is_dir():
            return None
        nome = obra
        if obra.strip():
            r = biblioteca.resolver_obra(base, obra, url)
            nome = r["obra"] if r["existente"] else obra
        return biblioteca.capitulo_existente(base, nome, organizacao.normalizar_numero(numero), titulo, url)

    def _pasta_do_leitor(self, caminho: str) -> Optional[Path]:
        """`/ler/<id>/sub/pasta/` → pasta real, só se estiver dentro de uma raiz que o usuário abriu."""
        pedacos = caminho.split("/")
        if len(pedacos) < 3 or pedacos[0] != "" or pedacos[1] != "ler":
            return None
        raiz = self.server.leitores.get(pedacos[2])  # type: ignore[attr-defined]
        if raiz is None:
            return None
        try:
            raiz = raiz.resolve(strict=True)
            alvo = (raiz / unquote("/".join(pedacos[3:])).lstrip("/\\")).resolve(strict=True)
        except (OSError, ValueError, RuntimeError):
            return None
        return alvo if alvo == raiz or alvo.is_relative_to(raiz) else None

    def _token_do_leitor(self, consulta: Dict[str, List[str]]) -> Optional[Tuple[str, bool]]:
        """Token da URL (`?t=`) ou do cookie `bt`. Devolve (token, veio_na_url) se for o token certo; senão None."""
        token = (consulta.get("t") or [""])[0]
        veio_na_url = bool(token)
        if not token:
            for parte in self.headers.get("Cookie", "").split(";"):
                nome, _, valor = parte.strip().partition("=")
                if nome == "bt":
                    token = valor.strip()
        if not hmac.compare_digest(token.encode(), self.server.token.encode()):  # type: ignore[attr-defined]
            return None
        return token, veio_na_url

    def _servir_leitor(self, partes, consulta: Dict[str, List[str]]) -> None:
        """Imagens da biblioteca (`/ler/<id>/<Obra>/<Capítulo>/<imagem>`) para o leitor. Só lê, e só imagens."""
        if self.headers.get("Host", "") not in self.server.hosts:  # type: ignore[attr-defined]
            return self._negar()
        autorizado = self._token_do_leitor(consulta)
        if autorizado is None:
            return self._negar()
        token, veio_na_url = autorizado
        alvo = self._pasta_do_leitor(partes.path)
        if alvo is not None and privado.menciona(self.server.raiz, [unquote("/".join(partes.path.split("/")[3:]))]):  # type: ignore[attr-defined]
            alvo = None
        if alvo is None or not alvo.is_file() or alvo.suffix.lower() not in TIPOS_LEITOR or alvo.name.startswith("."):
            return self._negar(404, "Arquivo não encontrado.")
        try:
            corpo = alvo.read_bytes()
        except OSError:
            return self._negar(404, "Arquivo não encontrado.")
        extras = {"Set-Cookie": f"bt={token}; Path=/ler/; HttpOnly; SameSite=Strict"} if veio_na_url else {}
        return self._enviar(200, TIPOS_LEITOR[alvo.suffix.lower()], corpo, cache="private, max-age=300", extras=extras)

    def _servir_pagina_leitor(self, consulta: Dict[str, List[str]]) -> None:
        """O leitor global (uma só página para todas as obras e capítulos). Entrega o token do notebook à página."""
        if self.headers.get("Host", "") not in self.server.hosts:  # type: ignore[attr-defined]
            return self._negar()
        autorizado = self._token_do_leitor(consulta)
        if autorizado is None:
            return self._negar()
        token, veio_na_url = autorizado
        extras = {"Set-Cookie": f"bt={token}; Path=/ler/; HttpOnly; SameSite=Strict"} if veio_na_url else {}
        meta = f'<meta name="baixador-token" content="{self.server.token}">'.encode()  # type: ignore[attr-defined]
        return self._enviar(200, "text/html; charset=utf-8", pagina_leitor(meta), extras=extras)

    def _dados_da_leitura(self, consulta: Dict[str, List[str]]) -> None:
        """`/api/leitura?c=<Obra/Capítulo>[&r=<id da raiz>]`: título, imagens e trechos traduzidos de um capítulo."""
        identificador = (consulta.get("r") or [ID_BIBLIOTECA])[0][:40]
        raiz = self.server.leitores.get(identificador)  # type: ignore[attr-defined]
        dados = dados_do_capitulo(raiz, (consulta.get("c") or [""])[0], admin=True) if raiz is not None else None   # leitura da biblioteca = verificação
        if dados is None:
            return self._negar(404, "Capítulo não encontrado.")
        base = f"/ler/{quote(identificador)}/" + "/".join(quote(p) for p in dados["rel"].split("/")) + "/"
        return self._json(200, {**dados, "base": base})

    @staticmethod
    def _numero(consulta: Dict[str, List[str]], nome: str, padrao: int) -> int:
        try:
            return max(int((consulta.get(nome) or [str(padrao)])[0]), -1)
        except ValueError:
            return padrao

    def do_GET(self) -> None:
        partes = urlsplit(self.path)
        consulta = parse_qs(partes.query)
        if partes.path.startswith("/ler/"):
            return self._servir_leitor(partes, consulta)
        if partes.path == "/leitor":
            return self._servir_pagina_leitor(consulta)
        if partes.path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if partes.path in ESTATICOS:                       # arquivos da própria interface (nada de segredo neles)
            if self.headers.get("Host", "") not in self.server.hosts:  # type: ignore[attr-defined]
                return self._negar()
            nome, tipo = ESTATICOS[partes.path]
            try:
                corpo, comprimido, etag = web_em_cache(nome)
            except OSError:
                return self._negar(404, "Arquivo da interface não encontrado.")
            extras = {"ETag": etag, "Vary": "Accept-Encoding"}
            if etag in self.headers.get("If-None-Match", ""):        # o navegador já tem esta versão: nada é reenviado
                self.send_response(304)
                for k, v in {**extras, "Cache-Control": "no-cache"}.items():
                    self.send_header(k, v)
                self.end_headers()
                return
            if "gzip" in self.headers.get("Accept-Encoding", "") and not tipo.startswith(("image/", "font/")):
                corpo, extras["Content-Encoding"] = comprimido, "gzip"
            return self._enviar(200, tipo, corpo, cache="no-cache", extras=extras)
        if not self._autorizado(consulta, metodo_post=False):
            return self._negar()
        caminho = partes.path
        manual: SessaoManual = self.server.manual  # type: ignore[attr-defined]
        raiz: Path = self.server.raiz  # type: ignore[attr-defined]
        if caminho.startswith("/api/privado") and self._rotas_privado(caminho, {}, raiz):
            return
        if privado.pedido_oculto(raiz, {k: (v if k in ("rel", "rels") else v[0]) for k, v in consulta.items() if k != "r"}):
            return self._negar(404, "Não encontrado.")

        if caminho == "/":
            try:
                return self._enviar(200, "text/html; charset=utf-8", ler_web(PAGINA))
            except OSError:
                return self._negar(500, "Arquivo da interface não encontrado.")

        if caminho == "/api/navegadores":
            return self._json(200, {"opcoes": navegadores.opcoes(), "padrao": navegadores.padrao()})

        if caminho == "/api/config":
            return self._json(200, {"pasta_padrao": str(PASTA_PADRAO), "id_biblioteca": ID_BIBLIOTECA})

        if caminho == "/api/capitulo":
            aba = (consulta.get("aba") or [""])[0][:300]
            url = (consulta.get("url") or [""])[0][:2048]
            base = (consulta.get("pasta") or [""])[0].strip()[:400]
            achado = organizacao.extrair_capitulo(aba, url)
            pasta = Path(base).expanduser() if base else raiz
            achado["existente"], achado["candidatas"], achado["motivo_obra"] = False, [], ""
            if pasta.is_dir():                             # reconhece a obra que você já tem (sem duplicar); em dúvida, só sugere
                r = biblioteca.resolver_obra(pasta, str(achado["obra"] or ""), url)
                achado["obra"] = r["obra"] or achado["obra"]
                achado["existente"], achado["candidatas"], achado["motivo_obra"] = r["existente"], r["candidatas"], r["motivo"]
            return self._json(200, achado)

        if caminho == "/api/capitulo/previa":
            def campo(nome: str) -> str:
                return (consulta.get(nome) or [""])[0][:200]
            base = campo("pasta").strip()
            obra_prev = campo("obra")
            if obra_prev.strip() and base and Path(base).expanduser().is_dir():          # mostra o destino real (obra já existente)
                r = biblioteca.resolver_obra(Path(base).expanduser(), obra_prev, (consulta.get("url") or [""])[0][:2048])
                obra_prev = r["obra"] if r["existente"] else obra_prev
            rel = organizacao.caminho_relativo(obra_prev, organizacao.normalizar_numero(campo("numero")), campo("titulo"))
            existe = self._capitulo_duplicado(Path(base).expanduser() if base else raiz, campo("obra"), campo("numero"), campo("titulo"), (consulta.get("url") or [""])[0][:2048])
            return self._json(200, {"rel": rel, "existe": existe, "sem_numero": bool(campo("obra").strip()) and not organizacao.normalizar_numero(campo("numero")) and not campo("titulo").strip()})

        if caminho == "/api/leitura":
            return self._dados_da_leitura(consulta)

        if caminho == "/api/exportar":                         # ZIP para o app do celular: ?rel=Obra/Cap (repetível) ou ?obra=Nome
            return self._exportar(consulta)

        if caminho == "/api/capa":                             # capa da obra (imagem), pela pasta da obra
            achada = ler_capa(raiz, (consulta.get("p") or [""])[0])
            if achada is None:
                return self._json(404, {"erro": "Sem capa."})
            return self._enviar(200, achada[1], achada[0], cache="private, max-age=300")
        if caminho == "/api/biblioteca":
            return self._json(200, biblioteca.listar(raiz) if raiz.is_dir() else {"obras": [], "versao": ""})

        if caminho == "/api/fila-download":
            return self._json(200, self.server.comandos.fila_downloads(privado.aberto()))  # type: ignore[attr-defined]
        if caminho == "/api/atualizacao-geral":                  # andamento de "atualizar todas as obras"
            return self._json(200, self.server.atualizacao_geral.instantaneo())  # type: ignore[attr-defined]

        if caminho == "/api/verificacao":                        # aba Atualizações: novidades por obra, configuração, histórico
            return self._json(200, verificacao.painel(raiz) if raiz.is_dir() else {"config": verificacao.ler()["config"], "ultima": 0, "andamento": {}, "obras": [], "historico": []})

        if caminho == "/api/versao":
            return self._json(200, {"versao": biblioteca.versao(raiz) if raiz.is_dir() else ""})

        if caminho == "/api/lixeira":
            lixeira.limpar_vencidos(raiz)
            return self._json(200, {"itens": lixeira.listar(raiz), "dias": lixeira.DIAS})

        if caminho == "/api/armazenamento/tamanhos":
            return self._json(200, armazenamento.tamanhos(raiz) if raiz.is_dir() else {"obras": {}, "lixeira": 0, "total": 0})

        if caminho == "/api/busca":                              # pesquisa no texto traduzido (FTS5); só atualiza o índice do que mudou
            q = (consulta.get("q") or [""])[0][:200]
            obra = (consulta.get("obra") or [""])[0] or None
            if len(q.strip()) < 2:
                return self._json(200, {"resultados": []})
            caps = busca.todos(raiz)
            busca.sincronizar(raiz, caps)
            res = busca.pesquisar(q, obra)
            nomes = {c["rel"]: c.get("rotulo") for c in caps}
            return self._json(200, {"resultados": [{**r, "rotulo": nomes.get(r["rel"]) or r["rel"]} for r in res]})
        if caminho == "/api/historico":
            return self._json(200, historico.resumo())
        if caminho == "/api/historico/obras":                    # histórico das obras (continua existindo depois de excluir a obra da biblioteca)
            return self._json(200, {"obras": historico.obras()})
        if caminho == "/api/armazenamento":
            return self._json(200, {**armazenamento.tamanhos(raiz), "orfaos": armazenamento.orfaos(raiz, self._rels_protegidos())})

        if caminho == "/api/celular/estado":
            return self._json(200, self.server.celular.estado())  # type: ignore[attr-defined]

        if caminho == "/api/traducao/estado":
            tarefa = self.server.traducao  # type: ignore[attr-defined]
            estado = tarefa.instantaneo(max(self._numero(consulta, "log", 0), 0))
            estado["google"] = {k: v for k, v in self.server.google.instantaneo().items() if k != "log"}  # type: ignore[attr-defined]
            # capítulos com textos preparados para a IA web vêm do disco: não somem entre lotes nem ao reabrir o programa
            presentes = {i.get("rel") for i in estado["itens"]}
            estado["itens"] = estado["itens"] + [
                {"nome": a["nome"], "rel": a["rel"], "estado": "aguardando", "etapa": "", "feitas": 1, "total": 1}
                for a in _aguardando_em_cache(self.server) if a["rel"] not in presentes
            ]
            ocultas = {i["rel"] for i in estado["itens"] if privado.menciona(raiz, [i.get("rel")]) and i.get("estado") in ("fila", "traduzindo", "interrompido")}
            if ocultas:                                          # modo privado fechou no meio: a fila privada continua, só não é mostrada (nem o nome)
                estado["avisos"] = list(estado.get("avisos") or []) + [f"{len(ocultas)} capítulo(s) de obra privada seguem na fila; abra o modo privado para ver."]
            return self._json(200, estado)

        if caminho == "/api/google/estado":
            return self._json(200, self.server.google.instantaneo())  # type: ignore[attr-defined]

        if caminho == "/api/traducao/config":
            return self._json(200, {**config.ler(), "motores": config.MOTORES, "modelos": config.MODELOS, "modos": config.MODOS, "idiomas": executor.IDIOMAS})

        if caminho == "/api/manual/estado":
            return self._json(200, manual.instantaneo(
                self._numero(consulta, "ex", -1), max(self._numero(consulta, "log", 0), 0), self._numero(consulta, "cv", -1)
            ))

        if caminho.startswith("/api/manual/imagem/"):
            texto = caminho[len("/api/manual/imagem/"):]
            achado = manual.colecao.dados_de(int(texto)) if texto.isdigit() else None
            if achado is None:
                return self._negar(404, "Imagem não encontrada.")
            dados, formato = achado
            tipo = TIPOS_IMAGEM.get("." + formato)
            if tipo is None:
                return self._negar(404, "Imagem não encontrada.")
            # ids nunca se repetem durante a execução, então a miniatura pode ficar em cache.
            return self._enviar(200, tipo, dados, cache="private, max-age=3600")

        return self._negar(404, "Endereço desconhecido.")

    # ------------------------------------------------------------ POST

    def do_POST(self) -> None:
        partes = urlsplit(self.path)
        self.close_connection = True   # recusas abaixo não leem o corpo: não reaproveitar a conexão
        if not self._autorizado(parse_qs(partes.query), metodo_post=True):
            return self._negar()
        if not (self.headers.get("Content-Type", "").lower().startswith("application/json")):
            return self._negar(415, "Use application/json.")
        try:
            tamanho = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._negar(400, "Requisição inválida.")
        if not 0 <= tamanho <= (web_ia.MAX_IMPORTACAO if partes.path in ("/api/web/importar", "/api/web/revisao/importar") else MAX_CORPO):
            return self._negar(413, "Requisição grande demais.")
        self.close_connection = False
        try:
            dados = json.loads(self.rfile.read(tamanho) or b"{}")
            if not isinstance(dados, dict):
                raise ValueError
        except ValueError:
            return self._negar(400, "JSON inválido.")

        manual: SessaoManual = self.server.manual  # type: ignore[attr-defined]
        raiz: Path = self.server.raiz  # type: ignore[attr-defined]
        caminho = partes.path
        if caminho.startswith("/api/privado"):
            if self._rotas_privado(caminho, dados, raiz):
                return
        elif privado.pedido_oculto(raiz, dados):
            return self._negar(404, "Não encontrado.")
        else:
            privado.estender()                                 # ação do usuário no notebook: o modo privado aberto não fecha no meio do trabalho

        if caminho == "/api/lidos":                            # marca/desmarca um capítulo como lido
            rel = dados.get("rel")
            if not isinstance(rel, str) or pasta_do_capitulo(raiz, rel) is None:
                return self._negar(400, "Capítulo inválido.")
            rel = rel.strip("/\\").replace("\\", "/")
            lidos.marcar(rel, bool(dados.get("lido", True)))
            historico.marcar_lido(rel, bool(dados.get("lido", True)))
            if dados.get("lido", True):
                historico.anotar_capitulo(pasta_do_capitulo(raiz, rel), lido=True)
            return self._json(200, {"ok": True})

        if caminho == "/api/historico/posicao":                # onde a pessoa parou no capítulo (o leitor manda de tempos em tempos)
            rel = dados.get("rel")
            if not isinstance(rel, str) or pasta_do_capitulo(raiz, rel) is None:
                return self._negar(400, "Capítulo inválido.")
            gravou = historico.salvar_posicao(rel.strip("/\\").replace("\\", "/"), dados.get("p"), dados.get("n"), dados.get("f"), dados.get("t"))
            if gravou:                                         # o progresso da obra acompanha a leitura, sem ação manual
                historico.anotar_capitulo(pasta_do_capitulo(raiz, rel), lido=True, pos={"p": dados.get("p"), "t": dados.get("n"), "f": dados.get("f")}, t=dados.get("t"))
            return self._json(200, {"ok": True, "gravou": gravou})

        if caminho.startswith("/api/fila-download/"):
            return self._post_fila(caminho[len("/api/fila-download/"):], dados)

        if caminho == "/api/atualizacao-geral/iniciar":          # o botão "Atualizar" de cada obra, repetido para todas, uma por vez
            geral = self.server.atualizacao_geral  # type: ignore[attr-defined]
            nomes = dados.get("obras")
            if nomes is not None and not (isinstance(nomes, list) and all(isinstance(n, str) for n in nomes)):
                return self._negar(400, "Lista de obras inválida.")
            if not str(dados.get("pasta", "")).strip():
                return self._negar(400, "Informe a pasta de destino (em “Navegador e destino”).")
            if str(dados.get("perfil", "proprio")) not in ("proprio", "temporario"):
                return self._negar(400, "Perfil inválido.")
            chaves = ("navegador", "caminho", "perfil", "bloquear_abas", "pasta", "espera", "ignorar_comentarios", "modo_busca", "traduzir")
            erro = geral.iniciar({k: dados[k] for k in chaves if k in dados}, nomes)
            return self._negar(409, erro) if erro else self._json(200, {"ok": True})
        if caminho == "/api/atualizacao-geral/cancelar":
            return self._json(200, {"ok": self.server.atualizacao_geral.cancelar()})  # type: ignore[attr-defined]
        if caminho == "/api/atualizacao-geral/limpar":
            return self._json(200, {"ok": self.server.atualizacao_geral.limpar()})  # type: ignore[attr-defined]
        if caminho == "/api/verificacao/iniciar":                # só descobre: nada é baixado nem traduzido
            nomes = dados.get("obras")
            if nomes is not None and not (isinstance(nomes, list) and all(isinstance(n, str) for n in nomes)):
                return self._negar(400, "Lista de obras inválida.")
            if verificacao._andamento.get("rodando"):
                return self._negar(409, "Já há uma verificação em andamento.")
            manual = self.server.manual  # type: ignore[attr-defined]

            def rodar() -> None:                              # sites com lista por script: lê no navegador (abre um se estiver livre e fecha no fim)
                try:
                    verificacao.verificar(self.server.raiz, so=nomes, forcar=bool(dados.get("forcar")), navegador=manual.ler_lista)  # type: ignore[attr-defined]
                finally:
                    manual.liberar_lista()
            threading.Thread(target=rodar, daemon=True, name="verificacao").start()
            return self._json(200, {"ok": True})
        if caminho == "/api/verificacao/cancelar":
            self.server.manual.cancelar_lista()  # type: ignore[attr-defined]
            return self._json(200, {"ok": verificacao.cancelar()})
        if caminho == "/api/verificacao/remover":                # tira a obra só do acompanhamento (nada da biblioteca é apagado); remover=false volta a acompanhar
            if not verificacao.remover_obra(raiz, str(dados.get("obra", "")), dados.get("remover", True) is not False):
                return self._negar(404, "Obra não encontrada no acompanhamento.")
            return self._json(200, {"ok": True})
        if caminho == "/api/verificacao/parar":                  # várias obras de uma vez; nenhum capítulo é apagado (remover=false: volta a acompanhar)
            nomes = dados.get("obras")
            if not isinstance(nomes, list) or not nomes or len(nomes) > 1000 or not all(isinstance(n, str) for n in nomes):
                return self._negar(400, "Escolha as obras.")
            if dados.get("remover", True) is False:
                voltaram = [n for n in nomes if verificacao.remover_obra(raiz, n, False)]
                return self._json(200, {"ok": True, "voltaram": voltaram})
            return self._json(200, {"ok": True, **verificacao.parar_de_acompanhar(raiz, nomes, dados.get("concluida") is True, dados.get("limpar_historico") is True)})
        if caminho == "/api/verificacao/config":
            c = dados
            if c.get("intervalo_h") is not None and c["intervalo_h"] not in verificacao.INTERVALOS_H:
                return self._negar(400, "Intervalo inválido.")
            return self._json(200, {"config": verificacao.definir_config(c.get("periodica"), c.get("intervalo_h"), c.get("desligadas"))})
        if caminho == "/api/verificacao/limpar-historico":     # só a lista do histórico; configuração e resultados atuais não mudam
            return self._json(200, {"ok": True, "removidos": verificacao.limpar_historico()})
        if caminho == "/api/verificacao/dispensar":
            if not verificacao.dispensar(str(dados.get("obra", "")), dados.get("numeros")):
                return self._negar(404, "Obra sem novidades registradas.")
            return self._json(200, {"ok": True})

        if caminho == "/api/historico/situacao":               # andamento / concluída / pausada (da OBRA no site; só a pessoa decide)
            if not historico.definir_situacao(str(dados.get("obra", "")), str(dados.get("situacao", "")), dados.get("t")):
                return self._negar(400, "Obra (no histórico) ou situação inválida, ou já está assim.")
            return self._json(200, {"ok": True})

        if caminho == "/api/traduzir":
            return self._traduzir(dados)

        if caminho == "/api/traducao/config":
            try:
                nova = config.salvar(dados.get("motor"), dados.get("modelo"), dados.get("modo"), dados.get("fundo_texto"), dados.get("google_revisao_ia"))
            except ValueError as erro:
                return self._negar(400, str(erro))
            return self._json(200, {**nova, "motores": config.MOTORES, "modelos": config.MODELOS, "modos": config.MODOS, "idiomas": executor.IDIOMAS})

        if caminho == "/api/traducao/excluir":
            obra, rel = str(dados.get("obra", ""))[:120], str(dados.get("rel", ""))[:300]
            if self._em_uso(obra, [rel] if rel else None):
                return self._negar(409, "Este capítulo está sendo traduzido agora (ou espera na fila). Cancele-o na aba Traduções antes de excluir.")
            if not obra and not rel:
                return self._negar(400, "Informe o capítulo ou a obra.")
            alvos = [
                raiz / c["rel"] for o in biblioteca.listar(raiz)["obras"]
                if not obra or organizacao._chave(o["nome"]) == organizacao._chave(obra)
                for c in o["capitulos"] if c["traduzido"] and (not rel or c["rel"] == rel)
            ]
            apagadas = 0
            try:
                for alvo in alvos:
                    apagadas += executor.apagar_traducao(alvo)
            except OSError as erro:
                return self._negar(500, f"Não foi possível apagar a tradução: {erro}")
            if not apagadas:
                return self._negar(404, "Não há tradução para excluir.")
            biblioteca.esquecer_versao()
            return self._json(200, {"ok": True, "traducoes": apagadas})

        if caminho == "/api/traducao/verificar":                  # o motor escolhido (ou o pedido) está pronto?
            return self._json(200, executor.verificar(str(dados.get("motor") or "") or None, str(dados.get("modelo") or "") or None))

        if caminho == "/api/traducao/cancelar":
            obra = str(dados.get("obra") or "")[:120]
            if obra:                                           # só a fila desta obra; as outras seguem
                self.server.traducao.parar(obra)  # type: ignore[attr-defined]
                return self._json(200, {"ok": True})
            self.server.google.cancelar()  # type: ignore[attr-defined]
            self.server.traducao.parar()  # type: ignore[attr-defined]
            return self._json(200, {"ok": True})

        if caminho == "/api/google/iniciar":                    # capítulos com textos preparados (ou só com falas faltando): o Google traduz de novo só o que falta
            pedidos = {str(r)[:300] for r in dados["rels"]} if isinstance(dados.get("rels"), list) else set()
            obra = str(dados.get("obra", ""))[:120]
            if not pedidos and not obra:
                return self._negar(400, "Escolha capítulos (rels) ou uma obra.")
            alvo = [raiz / a["rel"] for a in web_ia.aguardando_da_biblioteca(raiz)
                    if (a["rel"] in pedidos) or (obra and organizacao._chave(a["rel"].split("/", 1)[0]) == organizacao._chave(obra))]
            if not alvo:
                return self._negar(404, "Nenhum capítulo com textos preparados para o Google traduzir.")
            erro = google_nav.disponivel()
            if erro:
                return self._negar(422, erro)
            return self._json(200, {"ok": True, "conjuntos": self.server.google.enfileirar(alvo)})  # type: ignore[attr-defined]

        if caminho == "/api/traducao/cancelar-item":
            r = self.server.traducao.cancelar_item(str(dados.get("rel") or ""))  # type: ignore[attr-defined]
            if not r:
                return self._negar(409, "Esse capítulo não está mais na fila (ou use Cancelar para parar tudo).")
            return self._json(200, {"ok": True, "onde": r})

        if caminho == "/api/traducao/retomar-paradas":          # botão do topo: retoma tudo que parou (público e privado liberado); {recomecar: true} descarta só os restos da tentativa
            tarefa = self.server.traducao  # type: ignore[attr-defined]
            so_obra = organizacao._chave(str(dados.get("obra") or ""))                   # botão de uma obra só: não mexe nas outras
            visiveis = [i["rel"] for i in tarefa.instantaneo()["itens"] if i.get("rel") and not privado.menciona(raiz, [i["rel"]])
                        and (not so_obra or organizacao._chave(i["rel"].split("/", 1)[0]) == so_obra)]   # obra privada fechada nunca é retomada por quem não a vê
            try:
                res = tarefa.retomar_paradas(visiveis or ["\0"], bool(dados.get("recomecar")))
            except RuntimeError as erro:
                return self._negar(409, str(erro))
            return self._json(200, {"ok": True, **res}) if any(res.values()) else self._negar(409, "Não há tradução parada ou interrompida para retomar.")

        if caminho == "/api/traducao/retomar":                  # fila que sobrou de quando o programa foi fechado
            try:
                n = self.server.traducao.retomar([str(dados["rel"])[:300]] if dados.get("rel") else None)  # type: ignore[attr-defined]
            except RuntimeError as erro:
                return self._negar(409, str(erro))
            return self._json(200, {"ok": True, "retomados": n}) if n else self._negar(409, "Não há capítulo interrompido para retomar.")

        if caminho == "/api/traducao/remover":
            if not self.server.traducao.remover_interrompido(str(dados.get("rel") or "")[:300]):  # type: ignore[attr-defined]
                return self._negar(409, "Esse capítulo não está interrompido.")
            return self._json(200, {"ok": True})

        if caminho == "/api/traducao/tentar-novamente":        # refaz o que terminou cancelado ou com erro (um capítulo ou todos)
            try:
                n = self.server.traducao.tentar_novamente(str(dados.get("rel") or "")[:300])  # type: ignore[attr-defined]
            except ErroTraducao as erro:
                return self._negar(404, str(erro))
            except RuntimeError as erro:
                return self._negar(409, str(erro))
            return self._json(200, {"ok": True, "capitulos": n})

        if caminho == "/api/traducao/limpar":                  # tira da lista (só da lista) os cancelados e/ou traduzidos
            estados = dados.get("estados")
            try:
                n = self.server.traducao.limpar_registros(estados if isinstance(estados, list) else [])  # type: ignore[attr-defined]
            except ErroTraducao as erro:
                return self._negar(400, str(erro))
            return self._json(200, {"ok": True, "removidos": n})

        if caminho == "/api/falas/editar":                       # edição manual de falas traduzidas: {rel, edicoes: {id: texto}}
            rel, mud = str(dados.get("rel", "")), dados.get("edicoes")
            obra, _, cap = rel.partition("/")
            pasta = self.server.raiz / obra / cap  # type: ignore[attr-defined]
            if not isinstance(mud, dict) or not obra or not cap or "/" in cap or ".." in rel or obra.startswith(".") or not pasta.is_dir():
                return self._negar(400, "Capítulo ou edições inválidos.")
            try:
                r = edicoes.aplicar(pasta, {str(k)[:40]: v for k, v in list(mud.items())[:2000]})
            except ErroBaixador as erro:
                return self._negar(404, str(erro))
            if r["alteradas"]:
                biblioteca.esquecer_versao()
            return self._json(200, {"ok": True, **r})

        if caminho.startswith("/api/web/"):                      # tradução com IA na web (manual)
            return self._web_ia(caminho[len("/api/web/"):], dados)

        if caminho == "/api/traducao/abrir-leitor":
            return self._abrir_leitor(self.server.traducao.pasta)  # type: ignore[attr-defined]

        if caminho.startswith("/api/manual/"):
            return self._post_manual(manual, caminho[len("/api/manual/"):], dados)

        if caminho == "/api/biblioteca/capitulo":
            try:
                novo = biblioteca.reorganizar_capitulo(
                    raiz, str(dados.get("rel", ""))[:300], str(dados.get("obra", ""))[:120],
                    dados.get("numero"), str(dados.get("titulo", ""))[:120],
                )
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            except OSError as erro:
                return self._negar(500, f"Não foi possível mover a pasta: {erro}")
            return self._json(200, {"ok": True, "rel": novo})

        if caminho == "/api/biblioteca/obra":
            try:
                n = biblioteca.renomear_obra(raiz, str(dados.get("obra", ""))[:120], str(dados.get("novo", ""))[:120])
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            except OSError as erro:
                return self._negar(500, f"Não foi possível mover as pastas: {erro}")
            return self._json(200, {"ok": True, "capitulos": n})

        if caminho in ("/api/lixeira/restaurar", "/api/lixeira/apagar", "/api/lixeira/esvaziar"):
            try:
                if caminho.endswith("restaurar"):
                    r = lixeira.restaurar(raiz, str(dados.get("id", ""))[:80])
                    biblioteca.esquecer_versao()
                    return self._json(200, {"ok": True, **r})
                if caminho.endswith("apagar"):
                    lixeira.apagar(raiz, str(dados.get("id", ""))[:80])
                    return self._json(200, {"ok": True})
                return self._json(200, {"ok": True, "apagados": lixeira.esvaziar(raiz)})
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            except OSError as erro:
                return self._negar(500, f"Não foi possível concluir: {erro}")

        if caminho == "/api/armazenamento/limpar":
            lista = dados.get("caminhos")
            r = armazenamento.limpar_orfaos(raiz, self._rels_protegidos(), [str(x)[:400] for x in lista] if isinstance(lista, list) else [])
            return self._json(200, {"ok": True, **r})

        if caminho == "/api/biblioteca/obra/excluir":
            if self._em_uso(str(dados.get("obra", ""))[:120]):
                return self._negar(409, "Há capítulos desta obra sendo traduzidos (ou na fila). Cancele-os na aba Traduções antes de excluir.")
            if manual.salvando:
                return self._negar(409, "Há imagens sendo salvas agora. Espere terminar antes de excluir.")
            try:
                r = biblioteca.excluir_obra(raiz, str(dados.get("obra", ""))[:120])
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            except OSError as erro:
                return self._negar(500, f"Não foi possível apagar tudo: {erro}")
            return self._json(200, {"ok": True, **r})

        if caminho in ("/api/biblioteca/limpeza/previa", "/api/biblioteca/limpeza/executar"):   # capítulos baixados SÓ das obras escolhidas (vão para a Lixeira)
            nomes = dados.get("obras")
            if not isinstance(nomes, list) or not nomes or len(nomes) > 1000 or not all(isinstance(n, str) for n in nomes):
                return self._negar(400, "Escolha as obras.")
            nomes, so_lidos = [n[:120] for n in nomes], dados.get("so_lidos") is True
            try:
                previa = biblioteca.previa_limpeza(raiz, nomes, so_lidos)
                if caminho.endswith("/previa"):
                    return self._json(200, {"ok": True, **{k: v for k, v in previa.items()}, "obras": [{k: v for k, v in o.items() if k != "rels"} for o in previa["obras"]]})
                if self._em_uso("", [r for o in previa["obras"] for r in o["rels"]]):
                    return self._negar(409, "Algum destes capítulos está sendo traduzido (ou na fila). Cancele-o na aba Traduções antes de excluir.")
                if manual.salvando:
                    return self._negar(409, "Há imagens sendo salvas agora. Espere terminar antes de excluir.")
                return self._json(200, {"ok": True, **biblioteca.limpar_capitulos(raiz, nomes, so_lidos)})
            except ErroBaixador as erro:
                return self._negar(422, str(erro))

        if caminho == "/api/biblioteca/capitulos/excluir":            # só os capítulos escolhidos de uma obra
            rels = dados.get("rels")
            if not isinstance(rels, list) or len(rels) > 5000:
                return self._negar(400, "Escolha os capítulos.")
            if self._em_uso("", rels):
                return self._negar(409, "Algum destes capítulos está sendo traduzido (ou na fila). Cancele-o na aba Traduções antes de excluir.")
            if manual.salvando:
                return self._negar(409, "Há imagens sendo salvas agora. Espere terminar antes de excluir.")
            try:
                r = biblioteca.excluir_capitulos(raiz, str(dados.get("obra", ""))[:120], [str(x)[:300] for x in rels])
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            return self._json(200, {"ok": True, **r})

        if caminho == "/api/biblioteca/excluir-tudo":
            if str(dados.get("confirmacao", "")) != "APAGAR TUDO":
                return self._negar(400, "Confirmação ausente: nada foi apagado.")
            if self._em_uso():
                return self._negar(409, "Há capítulos sendo traduzidos (ou na fila). Cancele-os na aba Traduções antes de apagar tudo.")
            if manual.salvando:
                return self._negar(409, "Há imagens sendo salvas agora. Espere terminar antes de apagar.")
            try:
                r = biblioteca.excluir_tudo(raiz)
            except ErroBaixador as erro:
                return self._negar(422, str(erro))
            except OSError as erro:
                return self._negar(500, f"Não foi possível apagar tudo: {erro}")
            return self._json(200, {"ok": True, **r})

        if caminho == "/api/capa/baixar":
            return self._baixar_capa(manual, raiz, dados)

        if caminho == "/api/biblioteca/abrir-pasta":
            alvo = raiz
            rel = str(dados.get("rel", ""))[:300]
            if rel:
                achado = next((c for c in biblioteca.listar(raiz)["obras"] for c in c["capitulos"] if c["rel"] == rel), None)
                if achado is None:
                    return self._negar(404, "Capítulo não encontrado.")
                alvo = raiz / rel
            if not alvo.is_dir():
                return self._negar(404, "A pasta ainda não existe.")
            try:
                _abrir_no_sistema(alvo)
            except OSError as erro:
                return self._negar(500, f"Não foi possível abrir a pasta: {erro}")
            return self._json(200, {"ok": True})

        if caminho in ("/api/celular/ligar", "/api/celular/desligar", "/api/celular/trocar-chave"):
            celular: ControleCelular = self.server.celular  # type: ignore[attr-defined]
            lembrar = dados.get("lembrar")
            lembrar = lembrar if isinstance(lembrar, bool) else None
            try:
                if caminho.endswith("/ligar"):
                    celular.ligar(lembrar)
                elif caminho.endswith("/desligar"):
                    celular.desligar(lembrar)
                else:
                    celular.trocar_chave()
            except RuntimeError as erro:
                return self._negar(409, str(erro))
            return self._json(200, celular.estado())

        if caminho == "/api/celular/tailscale":              # nome *.ts.net deste notebook (digitado ou detectado)
            celular = self.server.celular  # type: ignore[attr-defined]
            try:
                if dados.get("detectar"):
                    achado = celular_servidor.detectar_tailscale()
                    if not achado:
                        return self._negar(404, "Não consegui achar o nome do Tailscale. Ele está instalado, aberto e conectado neste notebook (o comando `tailscale` funciona no PowerShell)? Você pode digitar o nome à mão: aparece em https://login.tailscale.com/admin/machines.")
                    celular.definir_tailscale(achado)
                else:
                    celular.definir_tailscale(str(dados.get("host", "")))
            except ValueError as erro:
                return self._negar(400, str(erro))
            return self._json(200, celular.estado())

        return self._negar(404, "Endereço desconhecido.")

    def _baixar_capa(self, manual: SessaoManual, raiz: Path, dados: Dict[str, Any]) -> None:
        """Botão "Baixar capa" / "Atualizar capa": busca na página da obra, com o navegador aberto. Falha não toca na biblioteca."""
        pasta = str(dados.get("pasta", ""))
        if not pasta or "/" in pasta or "\\" in pasta or pasta in (".", "..") or pasta.startswith("."):
            return self._negar(400, "Obra inválida.")
        pasta_obra = raiz / pasta
        if not pasta_obra.is_dir() or pasta_obra.is_symlink() or pasta_obra.parent.resolve() != raiz.resolve():
            return self._negar(404, "Pasta da obra não encontrada.")
        url = dados_obra.url_principal(pasta_obra) or dados_obra.url_dos_capitulos(pasta_obra) or ""
        if not url:
            return self._negar(422, "Não sei o endereço da página desta obra. Baixe um capítulo dela de novo pelo programa para eu guardar o endereço.")
        substituir = bool(dados.get("substituir"))
        if substituir is False and capa_obra.achar(pasta_obra) is not None:
            return self._negar(409, "Esta obra já tem capa. Use “Atualizar capa” para trocar.")

        def salvar_capa(imagem: bytes, origem: str) -> Optional[str]:
            if capa_obra.gravar(pasta_obra, imagem, substituir) is None:
                return None
            dados_obra.gravar(pasta_obra, pasta, url)
            biblioteca.esquecer_versao()
            return origem

        # 1) direto, sem abrir nada (funciona em sites sem verificação)
        if not manual.navegador_pronto():
            imagem, motivo = capa_obra.procurar(url, capa_obra.baixar_direto)
            if imagem and salvar_capa(imagem, ""):
                return self._json(200, {"ok": True, "mensagem": "Capa baixada e salva na pasta da obra."})
        # 2) pelo navegador: usa o que já está aberto; senão abre sozinho a página da obra (com login/verificação do site)
        aberto_por_nos = False
        if not manual.navegador_pronto():
            if manual.estado in ESTADOS_ATIVOS or manual.automatico_ativo or manual.salvando:
                return self._negar(409, "O navegador está ocupado (abrindo ou baixando). Espere terminar e tente de novo.")
            try:
                manual.abrir(url, str(dados.get("navegador", "auto")), str(dados.get("caminho", "")) or None,
                             str(dados.get("perfil", "proprio")) if str(dados.get("perfil", "proprio")) in ("proprio", "temporario") else "proprio",
                             bloquear_abas=bool(dados.get("bloquear_abas", True)))
            except (RuntimeError, ValueError, ErroBaixador) as erro:
                return self._negar(422, f"Não consegui abrir o navegador: {erro}")
            aberto_por_nos = True
            fim = time.monotonic() + 60
            while time.monotonic() < fim and manual.estado == "abrindo":
                time.sleep(0.3)
            if manual.estado != "aguardando":
                return self._negar(422, f"O navegador não abriu ({manual.erro or manual.estado}).")
        ok, mensagem = manual.baixar_capa(pasta_obra, url, substituir)
        if ok:
            dados_obra.gravar(pasta_obra, pasta, url)
            biblioteca.esquecer_versao()
            if aberto_por_nos:
                manual.fechar_navegador()                      # só fecha o que nós abrimos, e só quando deu certo
            return self._json(200, {"ok": True, "mensagem": mensagem})
        extra = " O navegador ficou aberto na página da obra: resolva o login/verificação nela e clique de novo." if aberto_por_nos else ""
        return self._negar(422, mensagem + extra)

    def _traduzir(self, dados: Dict[str, Any]) -> None:
        tarefa = self.server.traducao  # type: ignore[attr-defined]
        raiz: Path = self.server.raiz  # type: ignore[attr-defined]
        lote = str(dados.get("lote", ""))
        try:
            limite = Manipulador._limite_dos_dados(dados)           # 0 = sem limite (comportamento de sempre)
        except ValueError as erro:
            return self._negar(400, str(erro))
        restantes = 0
        if not dados.get("motor") and config.ler()["motor"] == "google":   # motor escolhido na configuração: mesmo caminho do pedido explícito
            dados = {**dados, "motor": "google"}
        google = dados.get("motor") == "google"
        web = dados.get("motor") in ("web", "google")
        cfg = config.para_execucao({**config.ler(), "motor": dados["motor"]}) if web else None     # só esta tarefa usa o motor "web"/"google"; a configuração geral não muda
        if google:
            erro_google = google_nav.disponivel()
            if erro_google:
                return self._negar(422, erro_google)

        def iniciar(lista: List[Path]) -> None:
            # Cada obra tem a sua fila (GerenciadorTraducao): obras diferentes entram juntas e andam em paralelo, e o que já roda não é tocado.
            if not web:
                return tarefa.adicionar(lista, cfg=cfg)
            if google:
                tarefa.iniciar_ou_enfileirar_web(lista, importado=False, google=True)
            else:
                tarefa.preparar_web(lista)                       # entra na preparação existente, sem refazer nem duplicar os capítulos dela
        try:
            if web:                                                      # preparar só o que ainda precisa de tradução
                alvo = [str(r)[:300] for r in dados["rels"]] if isinstance(dados.get("rels"), list) else []
                feitos = web_ia.ja_concluidos(raiz, alvo)
                if alvo and len(feitos) == len(set(alvo)):
                    return self._negar(409, "Estes capítulos já têm tradução concluída: " + ", ".join(feitos[:5]))
                if feitos:
                    dados = {**dados, "rels": [r for r in alvo if r not in feitos]}
                preparados = [r for r in dados["rels"] if web_ia.ler_textos(raiz / r)] if isinstance(dados.get("rels"), list) else []   # textos já preparados no disco: não prepara de novo nem duplica
                if preparados and google:                                # já preparados: o Google traduz direto, sem preparar de novo
                    self.server.google.enfileirar([raiz / r for r in preparados])  # type: ignore[attr-defined]
                    restam = [r for r in dados["rels"] if r not in preparados]
                    if not restam:
                        return self._json(200, {"ok": True, "conjuntos": len(preparados)})
                    dados = {**dados, "rels": restam}
                elif preparados:
                    restam = [r for r in dados["rels"] if r not in preparados]
                    if not restam:
                        return self._negar(409, "Estes capítulos já têm os textos preparados (ou a tradução importada): " + ", ".join(preparados[:5]))
                    dados = {**dados, "rels": restam}
            if lote in ("todos", "pendentes"):
                obra = str(dados.get("obra", ""))[:120]
                achados = [
                    (raiz / c["rel"], c) for o in biblioteca.listar(raiz)["obras"]
                    if not obra or organizacao._chave(o["nome"]) == organizacao._chave(obra)
                    for c in o["capitulos"] if (lote == "todos" and not web and not limite) or not c["traduzido"] or (web and c["incompleta"])   # com limite, nunca entra o que já está traduzido
                ]
                lista = [p for p, _ in achados]
                if not lista:
                    return self._negar(404, "Nenhum capítulo para traduzir.")
                if limite:                                                # rodada com limite: só os próximos N, do mais antigo ao mais novo; o resto fica para a próxima rodada
                    ocupados = tarefa.rels_em_preparacao() | ({a["rel"] for a in web_ia.aguardando_da_biblioteca(raiz)} if web else set())   # "aguardando a IA web" só ocupa vaga no motor web
                    novos = [p for p in lista if f"{p.parent.name}/{p.name}" not in ocupados]
                    if not novos:
                        return self._negar(404, "Nenhum capítulo novo para esta rodada: os pendentes já estão na fila (ou foram interrompidos; retome-os na aba Traduções).")
                    ordem = {p: organizacao.chave_ordem(c.get("numero"), c.get("titulo") or "") for p, c in achados}
                    novos.sort(key=lambda p: ordem[p])
                    restantes = len(novos) - min(limite, len(novos))
                    lista = novos[:limite]
                iniciar(lista)
                return self._json(200, {"ok": True, "conjuntos": len(lista), "restantes": restantes})
            if isinstance(dados.get("rels"), list):                      # capítulos escolhidos à mão (traduzir de novo)
                pedidos = {str(r)[:300] for r in dados["rels"]}
                lista = [raiz / c["rel"] for o in biblioteca.listar(raiz)["obras"] for c in o["capitulos"] if c["rel"] in pedidos]
                if not lista:
                    return self._negar(404, "Nenhum dos capítulos escolhidos foi encontrado.")
                iniciar(lista)
                return self._json(200, {"ok": True, "conjuntos": len(lista)})
            achado = next((c for o in biblioteca.listar(raiz)["obras"] for c in o["capitulos"] if c["rel"] == str(dados.get("rel", ""))), None)
            if achado is None:
                return self._negar(404, "Capítulo não encontrado. Baixe as imagens antes de traduzir.")
            iniciar([raiz / achado["rel"]])
        except RuntimeError as erro:
            return self._negar(409, str(erro))
        except ErroBaixador as erro:
            return self._negar(422, str(erro))
        return self._json(200, {"ok": True})

    def _rels_protegidos(self) -> set:
        """Capítulos que a limpeza de restos nunca toca: processados agora ou com preparação da IA web pendente."""
        return self.server.traducao.rels_em_preparacao() | {a["rel"] for a in web_ia.aguardando_da_biblioteca(self.server.raiz)}  # type: ignore[attr-defined]

    def _em_uso(self, obra: str = "", rels: Any = None) -> bool:
        """Algum capítulo (dos `rels`, ou da obra, ou qualquer um) está sendo traduzido ou espera na fila agora? Só esses não podem ser apagados."""
        ativos = self.server.traducao.rels_ativos()  # type: ignore[attr-defined]
        if not ativos:
            return False
        if rels:
            return bool(ativos & {str(r)[:300] for r in rels})
        if obra:
            chave = organizacao._chave(obra)
            return any(c["rel"] in ativos for o in biblioteca.listar_tudo(self.server.raiz)["obras"] if organizacao._chave(o["nome"]) == chave for c in o["capitulos"])  # type: ignore[attr-defined]
        return True

    def _web_ia(self, rota: str, dados: Dict[str, Any]) -> None:
        raiz: Path = self.server.raiz  # type: ignore[attr-defined]
        tarefa = self.server.traducao  # type: ignore[attr-defined]
        obra = str(dados.get("obra", ""))[:120]
        if rota == "capitulos":
            return self._json(200, {"capitulos": web_ia.estado_dos_capitulos(raiz, obra), "limite_padrao": web_ia.LIMITE_PADRAO})
        if rota == "obras-preparadas":                           # base da exportação de várias obras
            return self._json(200, {"obras": web_ia.obras_preparadas(raiz), "limite_padrao": web_ia.LIMITE_PADRAO})
        if rota in ("exportar-varias", "baixar-varias"):         # capítulos de várias obras num pedido só; a obra continua identificada em cada bloco
            rels = dados.get("rels")
            if not isinstance(rels, list):
                return self._negar(400, "Escolha os capítulos.")
            try:
                arquivos = web_ia.exportar_varias(raiz, [str(r)[:300] for r in rels], bool(dados.get("introducao", True)), bool(dados.get("dividir", False)), int(dados.get("limite") or web_ia.LIMITE_PADRAO), bool(dados.get("somente_pendentes", False)))
            except (ValueError, TypeError) as erro:
                return self._negar(422, str(erro))
            if rota == "exportar-varias":
                return self._json(200, {"arquivos": arquivos})
            if len(arquivos) == 1:
                corpo, tipo, nome = arquivos[0]["conteudo"].encode("utf-8"), "text/plain; charset=utf-8", arquivos[0]["nome"]
            else:
                corpo, tipo, nome = web_ia.zip_dos_arquivos(arquivos, "varias-obras"), "application/zip", "varias-obras-textos.zip"
            return self._enviar(200, tipo, corpo, extras={"Content-Disposition": f'attachment; filename="{nome}"'})
        if rota in ("exportar", "baixar"):
            rels = dados.get("rels")
            if not isinstance(rels, list):
                return self._negar(400, "Escolha os capítulos.")
            try:
                arquivos = web_ia.exportar(raiz, obra, [str(r)[:300] for r in rels], bool(dados.get("introducao", True)), bool(dados.get("dividir", False)), int(dados.get("limite") or web_ia.LIMITE_PADRAO), bool(dados.get("somente_pendentes")))
            except (ValueError, TypeError) as erro:
                return self._negar(422, str(erro))
            if rota == "exportar":
                return self._json(200, {"arquivos": arquivos})
            pasta = web_ia._nome_seguro(obra)
            if len(arquivos) == 1:
                corpo, tipo, nome = arquivos[0]["conteudo"].encode("utf-8"), "text/plain; charset=utf-8", arquivos[0]["nome"]
            else:
                corpo, tipo, nome = web_ia.zip_dos_arquivos(arquivos, pasta), "application/zip", f"{pasta}-textos.zip"
            return self._enviar(200, tipo, corpo, extras={"Content-Disposition": f'attachment; filename="{nome}"'})
        if rota == "glossario":
            try:
                return self._json(200, {"termos": edicoes.ler_glossario(raiz, obra)})
            except ErroBaixador as erro:
                return self._negar(404, str(erro))
        if rota == "idioma":
            try:
                return self._json(200, {"idioma": idioma.ler(raiz, obra), "idiomas": idioma.IDIOMAS})
            except ErroBaixador as erro:
                return self._negar(404, str(erro))
        if rota == "idioma/salvar":
            chave = organizacao._chave(obra)
            ocupados = tarefa.rels_ativos() | {a["rel"] for a in web_ia.aguardando_da_biblioteca(raiz)}
            if any(organizacao._chave(r.split("/", 1)[0]) == chave for r in ocupados):   # falas de idiomas diferentes não se misturam: espere terminar ou apague a preparação
                return self._negar(409, "Esta obra tem capítulos em preparação ou esperando a tradução. Conclua ou apague a preparação deles antes de trocar o idioma.")
            try:
                return self._json(200, {"ok": True, "idioma": idioma.gravar(raiz, obra, str(dados.get("idioma", "")))})
            except ErroBaixador as erro:
                return self._negar(400, str(erro))
        if rota == "glossario/salvar":
            try:
                termos = edicoes.gravar_glossario(raiz, obra, dados.get("termos"))
            except ErroBaixador as erro:
                return self._negar(400, str(erro))
            return self._json(200, {"ok": True, "termos": termos})
        if rota == "revisao/exportar":
            try:
                return self._json(200, {"arquivo": web_ia.exportar_revisao(raiz, obra)})
            except ValueError as erro:
                return self._negar(422, str(erro))
        if rota == "revisao/importar":
            textos = dados.get("textos")
            if not isinstance(textos, list) or not all(isinstance(t, str) for t in textos) or not any(t.strip() for t in textos):
                return self._negar(400, "Cole o texto revisado ou escolha os arquivos TXT.")
            r = web_ia.importar_revisao(raiz, obra, textos, bool(dados.get("gravar")))
            if r["aplicado"] and r["alteradas"]:
                biblioteca.esquecer_versao()
            return self._json(200, {"ok": True, **r})
        if rota == "importar":
            textos = dados.get("textos")
            if not isinstance(textos, list) or not all(isinstance(t, str) for t in textos) or not any(t.strip() for t in textos):
                return self._negar(400, "Cole o texto traduzido ou escolha os arquivos TXT.")
            analise = web_ia.analisar(raiz, textos)
            resposta: Dict[str, Any] = {"ok": True, "aplicado": False, "iniciou": 0}
            if dados.get("gravar"):
                completos = web_ia.gravar(analise)
                resposta["aplicado"] = True
                resposta.update(self._concluir_web(raiz, tarefa, completos))
            resposta["relatorio"] = web_ia.relatorio(analise)
            resposta["aplicando"] = [c["rel"] for c in analise["capitulos"].values() if c["completo"]] if dados.get("gravar") else []
            return self._json(200, resposta)
        if rota == "aplicados":                                  # confirmação: a tradução está mesmo aplicada no capítulo?
            rels = [str(r)[:300] for r in dados.get("rels", [])] if isinstance(dados.get("rels"), list) else []
            return self._json(200, {"aplicados": web_ia.aplicados(raiz, rels)})
        if rota == "aplicar":                                    # termina os capítulos que já têm todas as traduções
            rels = dados.get("rels") if isinstance(dados.get("rels"), list) else [c["rel"] for c in web_ia.estado_dos_capitulos(raiz, obra) if c["completo"]]
            validos = {c["rel"] for c in web_ia.estado_dos_capitulos(raiz, obra) if c["completo"]}
            alvo = [str(r) for r in rels if str(r) in validos]
            if not alvo:
                return self._negar(404, "Nenhum capítulo com todas as traduções importadas.")
            r = self._concluir_web(raiz, tarefa, alvo)
            if not r["iniciou"]:
                return self._negar(409, r["aviso"])
            return self._json(200, {"ok": True, **r})
        return self._negar(404, "Endereço desconhecido.")

    @staticmethod
    def _concluir_web(raiz: Path, tarefa: Any, completos: List[str]) -> Dict[str, Any]:
        """Capítulos com todas as traduções importadas: o tradutor termina a limpeza e libera a leitura. Se já há uma tradução
        em andamento nada é interrompido: as traduções ficam guardadas e podem ser aplicadas depois."""
        if not completos:
            return {"iniciou": 0}
        try:
            n = tarefa.iniciar_ou_enfileirar_web([raiz / r for r in completos])
        except RuntimeError:
            return {"iniciou": 0, "pendentes": len(completos), "aviso": "Há outra tradução em andamento. As traduções ficaram guardadas: quando ela terminar, clique em Importar de novo (com o mesmo texto) para aplicar."}
        return {"iniciou": n}

    def _exportar(self, consulta: Dict[str, List[str]]) -> None:
        """Monta o ZIP num arquivo temporário (não na memória) e o envia como download. Só lê a biblioteca."""
        raiz: Path = self.server.raiz  # type: ignore[attr-defined]
        rels, obra = consulta.get("rel", []), (consulta.get("obra") or [""])[0]
        if not (rels or obra):
            return self._negar(400, "Escolha capítulos (rel=) ou uma obra (obra=) para exportar.")
        pronto = exportar.zip_temporario(raiz, rels, obra)
        if pronto is None:
            return self._negar(404, "Nenhum capítulo encontrado para exportar.")
        arquivo, tamanho, nome = pronto
        with arquivo:
            exportar.transmitir(self, arquivo, tamanho, nome)

    def _abrir_leitor(self, pasta: Optional[Path]) -> None:
        """Abre no navegador padrão o leitor global no capítulo da `pasta` (que precisa ter imagens)."""
        if pasta is None or not listar_imagens(pasta):
            return self._negar(404, "Ainda não há imagens salvas para ler.")
        try:
            leitores = self.server.leitores  # type: ignore[attr-defined]
            raiz, rel = pasta.parent, pasta.name         # pasta de fora da biblioteca: o pai dela vira uma "raiz" só para leitura
            try:
                rp, rb = pasta.resolve(), PASTA_PADRAO.resolve()
                if rp != rb and rp.is_relative_to(rb):   # dentro da biblioteca: usa a biblioteca (navegação entre capítulos)
                    raiz, rel = rb, rp.relative_to(rb).as_posix()
            except OSError:
                pass
            identificador = next((k for k, v in leitores.items() if v == raiz), None)
            if identificador is None:
                identificador = secrets.token_urlsafe(6)
                leitores[identificador] = raiz
            numero = self.server.server_address[1]  # type: ignore[attr-defined]
            endereco = (
                f"http://127.0.0.1:{numero}/leitor?c={quote(rel, safe='')}&r={quote(identificador, safe='')}"
                f"&t={self.server.token}"  # type: ignore[attr-defined]
            )
            if not webbrowser.open(endereco):
                return self._negar(500, "Não foi possível abrir o navegador padrão.")
        except OSError as erro:
            return self._negar(500, f"Não foi possível abrir a página: {erro}")
        return self._json(200, {"ok": True})

    @staticmethod
    def _limite_dos_dados(dados: Dict[str, Any]) -> int:
        """Quantos capítulos baixar no automático (0 = sem limite, usado só pelo "Atualizar"). Valor inválido é erro, não 0 silencioso."""
        valor = dados.get("limite", 0)
        if isinstance(valor, bool) or not isinstance(valor, (int, float)) or valor != int(valor) or not 0 <= valor <= 10000:
            raise ValueError("Informe a quantidade de capítulos como um número inteiro.")
        return int(valor)

    def _post_fila(self, acao: str, dados: Dict[str, Any]) -> None:
        """Fila "baixar depois" da aba Baixar: a mesma fila de comandos do celular, com os ajustes desta tela."""
        gerente = self.server.comandos  # type: ignore[attr-defined]
        if acao == "continuar":
            gerente.retomar()
            return self._json(200, {"ok": True})
        if acao == "cancelar":
            status, corpo = gerente.cancelar(str(dados.get("id", "")), privado.aberto())
        elif acao == "enviar":
            ajustes = dados.get("ajustes")
            if not isinstance(ajustes, dict) or not str(ajustes.get("pasta", "")).strip():
                return self._negar(400, "Informe a pasta de destino (em “Ajustes”).")
            if str(ajustes.get("perfil", "proprio")) not in ("proprio", "temporario"):
                return self._negar(400, "Perfil inválido.")
            chaves = ("navegador", "caminho", "perfil", "bloquear_abas", "pasta", "espera", "ignorar_comentarios", "modo_busca", "traduzir")
            status, corpo = gerente.enviar(
                {"id": dados.get("id"), "tipo": "adicionar_obra", "quando": "fila",
                 "params": {"url": dados.get("url"), "obra": dados.get("obra"), "limite": dados.get("limite", 0)}},
                privado.aberto(), {k: ajustes[k] for k in chaves if k in ajustes})
        else:
            return self._negar(404, "Endereço desconhecido.")
        return self._json(status, corpo)

    def _post_manual(self, manual: SessaoManual, acao: str, dados: Dict[str, Any]) -> None:
        try:
            if acao == "abrir":
                url = str(dados.get("url", "")).strip()
                if not url or len(url) > 2048:
                    return self._negar(400, "Informe a URL do site.")
                if "://" not in url:
                    url = "https://" + url
                perfil = str(dados.get("perfil", "proprio"))
                if perfil not in ("proprio", "temporario"):
                    return self._negar(400, "Perfil inválido.")
                manual.abrir(
                    url, str(dados.get("navegador", "auto")), str(dados.get("caminho", "")) or None, perfil,
                    bloquear_abas=bool(dados.get("bloquear_abas", True)),
                )
            elif acao == "automatico":
                erro = iniciar_automatico(self.server, dados)
                if erro:
                    return self._negar(400, erro)
            elif acao == "continuar":
                manual.definir_continuar(bool(dados.get("ativo", False)), self._limite_dos_dados(dados) if "limite" in dados else None)
            elif acao == "procurar":
                espera = dados.get("espera", 30)
                if isinstance(espera, bool) or not isinstance(espera, (int, float)):
                    return self._negar(400, "O tempo de espera deve ser um número.")
                espera = max(5, min(int(espera), 300))
                modo = str(dados.get("modo", "rapido"))
                if modo not in ("carregamento", "rapido"):
                    return self._negar(400, "Modo de busca inválido.")
                manual.procurar(bool(dados.get("ignorar_comentarios", True)), espera, modo)
            elif acao == "proximo":
                manual.proximo_capitulo()
            elif acao == "cancelar":
                manual.cancelar_busca()
            elif acao == "fechar":
                if manual.automatico_ativo or dados.get("pausar"):     # parar de propósito não deve emendar no próximo da fila
                    self.server.comandos.pausar()  # type: ignore[attr-defined]
                manual.fechar_navegador()
            elif acao == "limpar":
                manual.limpar_lista()
            elif acao == "limpar-tudo":
                manual.limpar_tudo()
            elif acao == "baixar":
                ids = dados.get("indices")
                pasta = str(dados.get("pasta", "")).strip()
                if (
                    not isinstance(ids, list) or not ids or len(ids) > 500
                    or not all(isinstance(i, int) and not isinstance(i, bool) for i in ids)
                ):
                    return self._negar(400, "Marque ao menos uma imagem.")
                if not pasta or len(pasta) > 400:
                    return self._negar(400, "Informe a pasta de destino.")
                base_dir = Path(pasta).expanduser()
                if "obra" in dados and str(dados.get("obra", "")).strip() and base_dir.is_dir():   # obra já existente: nada de pasta duplicada
                    r = biblioteca.resolver_obra(base_dir, str(dados.get("obra", ""))[:120], str((dados.get("meta") or {}).get("url", ""))[:500] if isinstance(dados.get("meta"), dict) else "")
                    if r["existente"]:
                        dados = {**dados, "obra": r["obra"]}
                        if isinstance(dados.get("meta"), dict):
                            dados["meta"] = {**dados["meta"], "obra": r["obra"]}
                conjunto = self._conjunto_dos_dados(dados)
                meta = dados.get("meta")
                if isinstance(meta, dict) and str(meta.get("obra", "")).strip():
                    meta = {
                        "obra": str(meta.get("obra", ""))[:120], "numero": str(meta.get("numero", ""))[:10],
                        "titulo": str(meta.get("titulo", ""))[:120], "url": str(meta.get("url", ""))[:500],
                    }
                else:
                    meta = None
                destino = pasta_do_conjunto(pasta, conjunto)
                if meta is not None and "obra" in dados:
                    existente = self._capitulo_duplicado(base_dir, meta["obra"], meta["numero"], meta["titulo"], meta["url"])
                    if existente and not manual.salvando_neste_destino(Path(destino)):
                        return self._negar(409, f"Este capítulo já existe na biblioteca ({existente}). Não baixei de novo para não duplicar.")
                return self._json(200, manual.baixar(ids, destino, meta))
            elif acao == "abrir-leitor":
                return self._abrir_leitor(manual.pasta_destino())
            elif acao == "abrir-pasta":
                pasta_destino = manual.pasta_destino()
                if pasta_destino is None or not pasta_destino.is_dir():
                    return self._negar(404, "A pasta ainda não existe.")
                try:
                    _abrir_no_sistema(pasta_destino)
                except OSError as erro:
                    return self._negar(500, f"Não foi possível abrir a pasta: {erro}")
            else:
                return self._negar(404, "Endereço desconhecido.")
        except (ValueError, ErroBaixador) as erro:
            return self._negar(400, str(erro))
        except RuntimeError as erro:
            return self._negar(409, str(erro))
        return self._json(200, {"ok": True})


def _partida_da_atualizacao_geral(raiz: Path, o: Dict[str, Any]) -> str:
    """Endereço de onde a atualização GERAL parte: o último capítulo que a obra já teve (registro persistente), mesmo que o arquivo tenha sido apagado,
    para não redescobrir capítulos antigos como novidade. O botão "Atualizar" da obra continua partindo do último capítulo que está na biblioteca
    (`ultima_url`), então baixar de novo um capítulo apagado segue possível por ele."""
    guardado_n, guardado_url = verificacao.ultimo_conhecido(raiz, o["nome"], o.get("url", ""))
    numeros = [float(c["numero"]) for c in o["capitulos"] if c.get("numero") is not None]
    try:
        if guardado_url and float(guardado_n) > max(numeros, default=-1.0):
            return guardado_url
    except (TypeError, ValueError):
        pass
    return o.get("ultima_url", "")


def iniciar_automatico(servidor: Any, dados: Dict[str, Any]) -> Optional[str]:
    """Começa o download automático (o que o botão "Atualizar" e a atualização geral pedem). Devolve a mensagem de erro de validação, ou None.
    Valor inválido levanta ValueError (quem chama decide); é a ÚNICA porta para o automático, para o individual e o geral não divergirem."""
    url = str(dados.get("url", "")).strip()
    pasta = str(dados.get("pasta", "")).strip()
    if not url or len(url) > 2048:
        return ("Informe a URL do site.")
    if not pasta or len(pasta) > 400:
        return ("Informe a pasta de destino.")
    if "://" not in url:
        url = "https://" + url
    perfil = str(dados.get("perfil", "proprio"))
    if perfil not in ("proprio", "temporario"):
        return ("Perfil inválido.")
    espera = dados.get("espera", 30)
    if isinstance(espera, bool) or not isinstance(espera, (int, float)):
        return ("O tempo de espera deve ser um número.")
    organizar = None
    if "obra" in dados:                       # organização por obra: capítulo identificado pela aba
        organizar = {
            "obra": str(dados.get("obra", ""))[:120], "numero": str(dados.get("numero", ""))[:10],
            "titulo": str(dados.get("titulo", ""))[:120],
        }
    ao_concluir: Optional[Callable[[List[Path]], None]] = None
    if bool(dados.get("traduzir", False)) and bool(dados.get("continuar", False)) and organizar is not None:
        tarefa = servidor.traducao

        ao_concluir = lambda pastas, tarefa=tarefa: tarefa.iniciar_lote(pastas)  # noqa: E731

    servidor.manual.automatico(
        url, pasta if organizar is not None else pasta_do_conjunto(pasta, Manipulador._conjunto_dos_dados(dados)),
        str(dados.get("navegador", "auto")), str(dados.get("caminho", "")) or None, perfil,
        bloquear_abas=bool(dados.get("bloquear_abas", True)),
        espera=max(5, min(int(espera), 300)),
        ignorar_comentarios=bool(dados.get("ignorar_comentarios", True)),
        organizar=organizar,
        continuar=bool(dados.get("continuar", False)) and organizar is not None,
        modo_busca="carregamento" if str(dados.get("modo_busca", "")) == "carregamento" else "rapido",
        ao_concluir=ao_concluir,
        pular_primeiro=bool(dados.get("atualizar", False)),
        limite=Manipulador._limite_dos_dados(dados),
    )
    return None


def criar_servidor(
    token: str, porta: int = 0, manual: Optional[SessaoManual] = None, raiz: Optional[Path] = None,
    celular: Optional[ControleCelular] = None,
) -> ThreadingHTTPServer:
    """Cria o servidor preso a 127.0.0.1 (porta 0 = escolhe uma livre)."""
    servidor = ServidorSilencioso(("127.0.0.1", porta), Manipulador)
    servidor.daemon_threads = True
    numero = servidor.server_address[1]
    servidor.raiz = Path(raiz) if raiz is not None else PASTA_PADRAO  # type: ignore[attr-defined]
    verificacao.iniciar_periodico(servidor.raiz)           # relógio da verificação periódica (desligada até a pessoa ligar)
    servidor.manual = manual if manual is not None else SessaoManual()  # type: ignore[attr-defined]
    servidor.traducao = GerenciadorTraducao()  # type: ignore[attr-defined]   # uma fila por obra, rodando juntas (limite de vagas)
    servidor.google = TarefaGoogle(  # type: ignore[attr-defined]
        servidor.raiz, concluir=lambda pastas: servidor.traducao.iniciar_ou_enfileirar_web(pastas, importado=True, google=True),
        anotar=servidor.traducao.anotar_etapa, registrar=servidor.traducao.registrar, mais_vem=servidor.traducao.preparando)
    servidor.traducao.ao_aguardar = lambda pasta: servidor.google.enfileirar([pasta])  # type: ignore[attr-defined]

    def obras_para_atualizar(todas: bool = False) -> List[Dict[str, Any]]:
        """As obras que a biblioteca mostra AGORA (privadas ocultas ficam de fora), menos as que a pessoa desligou/removeu na aba Atualizações."""
        if not servidor.raiz.is_dir():
            return []
        cfg = verificacao.ler()["config"]
        fora = set(cfg["desligadas"]) | set(cfg["removidas"])
        return [{"nome": o["nome"], "ultima_url": _partida_da_atualizacao_geral(servidor.raiz, o), "capitulos": len(o["capitulos"])}
                for o in biblioteca.listar(servidor.raiz)["obras"] if todas or o["nome"] not in fora]

    servidor.atualizacao_geral = AtualizacaoGeral(servidor.manual, obras_para_atualizar, lambda d: iniciar_automatico(servidor, d),  # type: ignore[attr-defined]
                                                  verificacao.registrar_resultado if raiz is None else None)   # só a biblioteca de verdade guarda os resultados (testes não)
    if raiz is None:                                      # só a biblioteca de verdade guarda a fila (testes e bibliotecas de teste não)
        servidor.traducao.usar_arquivo_fila(DADOS / "fila.json", servidor.raiz)  # type: ignore[attr-defined]
    servidor.celular = celular if celular is not None else ControleCelular(servidor.raiz)  # type: ignore[attr-defined]
    servidor.comandos = GerenteComandos(  # type: ignore[attr-defined]
        servidor.raiz, servidor.manual, servidor.traducao, servidor.atualizacao_geral, lambda d: iniciar_automatico(servidor, d),
        DADOS / "comandos.json" if raiz is None else None)   # pedidos do celular (fila de comandos); só a biblioteca de verdade os guarda em disco
    if hasattr(servidor.celular, "definir_comandos"):  # type: ignore[attr-defined]
        servidor.celular.definir_comandos(servidor.comandos)  # type: ignore[attr-defined]
    servidor.leitores = {ID_BIBLIOTECA: servidor.raiz}  # type: ignore[attr-defined]
    servidor.token = token  # type: ignore[attr-defined]
    servidor.hosts = {f"127.0.0.1:{numero}", f"localhost:{numero}"}  # type: ignore[attr-defined]
    servidor.origens = {f"http://{h}" for h in servidor.hosts}  # type: ignore[attr-defined]
    return servidor


def _manutencao_da_biblioteca() -> None:
    """Passos de arrumação da biblioteca (idempotentes). Cada um percorre TODAS as pastas, então o custo cresce com a biblioteca."""
    try:                                                  # leva capítulos antigos para obras/Obra/Capítulo (só move, nunca apaga)
        relatorio = estrutura.normalizar(PASTA_PADRAO)
        if relatorio["movidos"]:
            print(f"Biblioteca organizada em Obra/Capítulo: {len(relatorio['movidos'])} pasta(s) movida(s).")
        for erro in relatorio["erros"]:
            print(f"Aviso (biblioteca): {erro}")
    except Exception as erro:
        print(f"Aviso: não consegui organizar a biblioteca antiga ({erro.__class__.__name__}); nada foi perdido.")
    try:                                                  # obras que já estão na biblioteca entram no histórico (só acrescenta)
        historico.sincronizar_biblioteca(PASTA_PADRAO)
    except Exception as erro:
        print(f"Aviso: não consegui atualizar o histórico das obras ({erro.__class__.__name__}).")
    try:                                                  # imagens de cada capítulo em Capítulo/img (os .json ficam na raiz do capítulo)
        relatorio = estrutura.mover_imagens_para_img(PASTA_PADRAO)
        if relatorio["capitulos"]:
            print(f"Biblioteca: imagens de {len(relatorio['capitulos'])} capítulo(s) movidas para a subpasta img/ (os .json ficam na pasta do capítulo).")
        for erro in relatorio["erros"]:
            print(f"Aviso (biblioteca): {erro}")
    except Exception as erro:
        print(f"Aviso: não consegui mover as imagens para img/ ({erro.__class__.__name__}); nada foi perdido e o leitor continua achando.")
    try:                                                  # arquivos do sistema de tradução antigo (formato incompatível com o novo)
        relatorio = legado.limpar(PASTA_PADRAO)
        if relatorio["apagados"]:
            print(f"Tradução: {len(relatorio['apagados'])} arquivo(s) do sistema antigo removido(s) da biblioteca; reprocesse os capítulos na aba Traduções.")
        for erro in relatorio["erros"]:
            print(f"Aviso (tradução antiga): {erro}")
    except Exception as erro:
        print(f"Aviso: não consegui limpar os arquivos da tradução antiga ({erro.__class__.__name__}); nada foi perdido.")


def _arrumar_biblioteca() -> None:
    """Na primeira vez (sem a marca em dados/) roda antes de abrir, como sempre; depois disso a biblioteca já está arrumada e a
    varredura segue em segundo plano, para não atrasar a abertura da interface."""
    marca = DADOS / "manutencao.json"
    if marca.is_file():
        threading.Thread(target=_manutencao_da_biblioteca, name="manutencao-biblioteca", daemon=True).start()
        return
    _manutencao_da_biblioteca()
    try:
        marca.parent.mkdir(parents=True, exist_ok=True)
        marca.write_text(json.dumps({"versao": 1, "arrumada_em": int(time.time())}), encoding="utf-8")
    except OSError:
        pass


def abrir_interface(abrir_navegador: bool = True) -> int:
    aviso_pasta = migrar_pasta_biblioteca()
    if aviso_pasta:
        print(aviso_pasta)
    PASTA_PADRAO.mkdir(parents=True, exist_ok=True)
    migrar_dados_antigos()
    try:
        lixeira.limpar_vencidos(PASTA_PADRAO)            # o que está na lixeira há mais de 14 dias é apagado de vez
    except OSError:
        pass
    try:                                                  # histórico no formato compacto (uma vez só; faz backup em backup_json/ e confere antes e depois)
        mig = historico.migrar()
        if mig["erro"]:
            print(f"Aviso: histórico não migrado: {mig['erro']}")
        elif mig["migrado"]:
            print(f"Histórico compactado: {mig['antes']} -> {mig['depois']} bytes (backup em {mig['backup']}).")
    except Exception as erro:
        print(f"Aviso: não consegui compactar o histórico ({erro.__class__.__name__}); nada foi alterado.")
    _arrumar_biblioteca()
    token = secrets.token_urlsafe(24)
    atualizador = Atualizador(RAIZ, DADOS / "apk")
    from baixador.biblioteca import capitulo
    capitulo.lembrar_imagens(DADOS / "cache_imagens.json")
    servidor = criar_servidor(token, celular=ControleCelular(PASTA_PADRAO, ARQUIVO_CELULAR, atualizador))
    endereco = f"http://127.0.0.1:{servidor.server_address[1]}/?t={token}"
    try:                                                  # o que parou porque o programa foi fechado continua sozinho
        retomados = servidor.traducao.retomar()  # type: ignore[attr-defined]
        if retomados:
            print(f"Tradução: retomando {retomados} capítulo(s) que ficaram parados.")
    except Exception as erro:                             # não impede o programa de abrir: continuam na lista para retomar à mão
        print(f"Aviso: não consegui retomar as traduções paradas ({erro.__class__.__name__}).")
    if servidor.celular.ligar_ao_abrir:  # type: ignore[attr-defined]
        try:
            servidor.celular.ligar()  # type: ignore[attr-defined]
        except RuntimeError as erro:
            print(f"Aviso: {erro}")
    print("Baixador de Imagens em:")
    print(f"  {endereco}")
    print("Se a página não abrir sozinha, copie o endereço acima no navegador.")
    print("Este endereço só funciona neste computador. Pressione Ctrl+C aqui para encerrar.")
    if abrir_navegador:
        try:
            webbrowser.open(endereco)
        except Exception:
            pass
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        print("\nEncerrando...")
    finally:
        servidor.celular.desligar()  # type: ignore[attr-defined]
        servidor.manual.encerrar()  # type: ignore[attr-defined]
        servidor.traducao.parar()  # type: ignore[attr-defined]
        servidor.server_close()
    return 0
