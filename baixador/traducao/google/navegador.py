"""Automação do Google Tradutor com Playwright (janela visível, perfil próprio).

Use SEMPRE na mesma thread que criou o objeto (a API síncrona do Playwright exige). Nenhum texto das obras é gravado em disco aqui.
"""

from __future__ import annotations

import time
from typing import Callable, Optional
from urllib.parse import parse_qs, urlencode, urlparse, urlunparse

from baixador.navegador import navegadores

URL = "https://translate.google.com.br/?hl=pt-BR&tab=TT"
ROTULO_TEXTO = "Texto de origem"
ROTULO_MAIS_ORIGEM = "Mais idiomas de origem"
ROTULO_MAIS_DESTINO = "Mais idiomas de chegada"
LIMITE_CARACTERES = 5000          # limite do site por envio; a fila usa este número
TEMPO_PAGINA = 30                 # segundos
TEMPO_TRADUCAO = 40
ESTAVEL_POR = 1.0                 # o resultado precisa ficar igual por este tempo
INTERVALO = 0.25
PERFIL = "google-tradutor"


class ErroGoogle(Exception):
    pass


class Cancelado(ErroGoogle):
    pass


class TempoEsgotado(ErroGoogle):
    pass


def disponivel() -> Optional[str]:
    """None se dá para usar; senão, o motivo (Playwright ausente)."""
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return "O Playwright não está instalado. Na pasta do projeto, rode: python -m pip install -r requirements.txt"
    return None


class GoogleTradutor:
    def __init__(self, origem: str = "auto", destino: str = "pt", escolha_navegador: str = "auto", url: str = URL,
                 cancelado: Callable[[], bool] = lambda: False, mostrar: bool = True):
        self.origem, self.destino, self.url = origem, destino, url
        self._escolha, self._cancelado, self._mostrar = escolha_navegador, cancelado, mostrar
        self._pw = self._ctx = self.page = None

    # ------------------------------------------------------------ ciclo de vida
    def iniciar(self) -> None:
        erro = disponivel()
        if erro:
            raise ErroGoogle(erro)
        from playwright.sync_api import Error as ErroPW
        from playwright.sync_api import sync_playwright
        try:
            self._pw = sync_playwright().start()
        except Exception as e:
            raise ErroGoogle(f"Não foi possível iniciar o Playwright: {e}") from None
        ultimo = ""
        for args in navegadores.tentativas(self._escolha):
            try:
                pasta = navegadores.pasta_perfis() / f"{PERFIL}-{navegadores.chave_do_navegador(args)}"
                pasta.mkdir(parents=True, exist_ok=True)
                self._ctx = self._pw.chromium.launch_persistent_context(str(pasta), headless=not self._mostrar, no_viewport=True, locale="pt-BR", **args)
                break
            except (ErroPW, OSError) as e:
                ultimo = str(e).splitlines()[0][:200] if str(e) else type(e).__name__
        if self._ctx is None:
            self.fechar()
            raise ErroGoogle("Não foi possível abrir o navegador para o Google Tradutor. " + ultimo)
        self._ctx.set_default_timeout(TEMPO_PAGINA * 1000)
        pags = [p for p in self._ctx.pages if not p.is_closed()]
        self.page = pags[0] if pags else self._ctx.new_page()
        try:
            self.page.goto(self.url)
            self._esperar_campo()
            self.definir_idioma("src", self.origem)
            self.definir_idioma("dst", self.destino)
        except Exception:
            self.fechar()
            raise

    def fechar(self) -> None:
        for objeto, metodo in ((self._ctx, "close"), (self._pw, "stop")):
            try:
                if objeto is not None:
                    getattr(objeto, metodo)()
            except Exception:
                pass
        self._ctx = self._pw = self.page = None

    def aberto(self) -> bool:
        try:
            return self.page is not None and not self.page.is_closed()
        except Exception:
            return False

    # ------------------------------------------------------------ página
    def _campo(self):
        return self.page.locator(f'textarea[aria-label="{ROTULO_TEXTO}"]')

    def _checar(self) -> None:
        if self._cancelado():
            raise Cancelado("cancelado")
        if not self.aberto():
            raise ErroGoogle("A janela do Google Tradutor foi fechada.")
        u = self.page.url
        if "/sorry/" in u or "consent." in u:
            raise ErroGoogle("O Google pediu verificação/consentimento. Resolva na janela aberta e tente de novo.")

    def _esperar_campo(self) -> None:
        self._checar()
        try:
            self._campo().first.wait_for(state="visible", timeout=TEMPO_PAGINA * 1000)
        except Exception:
            raise ErroGoogle(f'Campo de texto do Google Tradutor não encontrado (textarea[aria-label="{ROTULO_TEXTO}"]); a página pode ter mudado.') from None

    def _mais(self, lado: str):
        return self.page.locator(f'button[aria-label^="{ROTULO_MAIS_ORIGEM if lado == "src" else ROTULO_MAIS_DESTINO}"]')

    def definir_idioma(self, lado: str, codigo: str) -> None:
        try:
            self._idioma_pela_tela(lado, codigo)
        except Exception:
            u = urlparse(self.page.url)
            q = {k: v[0] for k, v in parse_qs(u.query).items()}
            q["sl" if lado == "src" else "tl"] = codigo
            q["op"] = "translate"
            q.pop("text", None)
            self.page.goto(urlunparse(u._replace(query=urlencode(q))))
            self._esperar_campo()
        if lado == "src":
            self.origem = codigo
        else:
            self.destino = codigo

    def _idioma_pela_tela(self, lado: str, codigo: str) -> None:
        if self._mais(lado).count() == 0:
            raise ErroGoogle("sem botão de idiomas")
        barra = self._mais(lado).first.locator("xpath=..")
        aba = barra.locator(f'button[role="tab"][data-language-code="{codigo}"]')
        if aba.count() and aba.first.is_visible():
            if aba.first.get_attribute("aria-selected") != "true":
                aba.first.click()
        else:
            self._mais(lado).first.click()
            item = self.page.locator(f'[data-language-code="{codigo}"]:not([role="tab"])').locator("visible=true")
            item.first.wait_for(state="visible", timeout=5000)
            item.first.click()
        if codigo != "auto":
            self.page.wait_for_timeout(300)
            sel = barra.locator('button[role="tab"][aria-selected="true"]')
            if not sel.count() or sel.first.get_attribute("data-language-code") != codigo:
                raise ErroGoogle("idioma não ficou selecionado")

    # ------------------------------------------------------------ resultado
    def _seletores(self):
        return ['[jsname="W297wb"]', f'div[aria-live] span[lang^="{self.destino}"]', f'span[lang^="{self.destino}"]']

    def _ler(self) -> str:
        for sel in self._seletores():
            loc = self.page.locator(sel)
            if loc.count() == 0:
                continue
            textos = [t.strip() for t in loc.all_inner_texts() if t.strip()]
            textos = [t for t in textos if not any(len(o) > len(t) and t in o for o in textos)]   # tira trechos aninhados
            if textos:
                return "\n".join(textos)
        return ""

    def traduzir(self, texto: str) -> str:
        texto = texto.strip()
        if not texto:
            raise ErroGoogle("Texto vazio.")
        if len(texto) > LIMITE_CARACTERES:
            raise ErroGoogle(f"Texto com {len(texto)} caracteres; o limite é {LIMITE_CARACTERES}.")
        self._checar()
        campo = self._campo().first
        try:
            campo.wait_for(state="visible", timeout=5000)
        except Exception:
            raise ErroGoogle("O campo de texto sumiu da página do Google Tradutor.") from None
        campo.fill("")
        fim = time.time() + 3
        while time.time() < fim and self._ler():           # espera a tradução anterior sumir
            self.page.wait_for_timeout(150)
        campo.fill(texto)
        return self._esperar_resultado()

    def _esperar_resultado(self) -> str:
        limite, ultimo, desde = time.time() + TEMPO_TRADUCAO, "", 0.0
        while time.time() < limite:
            self._checar()
            atual = self._ler()
            if atual and atual == ultimo:
                if time.time() - desde >= ESTAVEL_POR:
                    return atual
            else:
                ultimo, desde = atual, time.time()
            self.page.wait_for_timeout(int(INTERVALO * 1000))
        raise TempoEsgotado("O resultado do Google Tradutor não estabilizou a tempo." if ultimo else "O Google Tradutor não devolveu resultado (os seletores podem ter mudado).")
