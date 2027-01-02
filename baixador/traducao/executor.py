"""Ponte entre o Baixador e o sistema de tradução em Node.js (pasta `tradutor/`).

Toda a tradução (balões, OCR, motor, limpeza do texto original) roda no Node. Este módulo só: acha o Node, chama
`tradutor/src/processar-capitulo.js` um capítulo por vez, lê as linhas de progresso que ele escreve e mostra o andamento
para a interface. O resultado (`traducao.json` + `traducao/limpeza/*.png`) é gravado pelo próprio Node dentro do capítulo.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple

from baixador import configuracao
from baixador.biblioteca import historico
from baixador.nucleo import ambiente, duravel, energia
from baixador.nucleo.erros import ErroBaixador
from baixador.traducao import config, idioma

TRADUTOR = configuracao.RAIZ / "tradutor"
ENTRADA = TRADUTOR / "src" / "processar-capitulo.js"
NODE_MINIMO = (22, 9)
IDIOMAS = "idioma original de cada obra → pt-BR"           # o idioma vem de <obra>/idioma.json (padrão inglês): ver traducao/idioma.py

# Quanto cada etapa pesa na barra de progresso de um capítulo (soma 1).
PESOS = {"etapa3": 0.15, "etapa8": 0.05, "etapa4a": 0.30, "etapa4b": 0.35, "etapa4c": 0.0, "etapa6": 0.10, "leitor": 0.05}
ROTULOS = {
    "etapa3": "Achando balões", "etapa8": "Achando textos", "etapa4a": "Lendo o texto (OCR)",
    "etapa4b": "Traduzindo", "etapa4c": "Montando", "etapa6": "Limpando o texto original", "leitor": "Finalizando",
}
ESCALA = 1000                                            # feitas/total de um capítulo vão de 0 a 1000


class ErroTraducao(ErroBaixador):
    """Falha esperada da tradução, com mensagem pronta para o usuário."""


TRAVADA_S = 600                       # sem sinal do tradutor por tanto tempo: a interface avisa que parou e oferece retomar


class _AbortarFila(Exception):
    """O motor (ou o Node) não está utilizável: continuar só repetiria o erro nos capítulos seguintes."""


# ------------------------------------------------------------------ Node

def _opcoes_processo() -> Dict[str, Any]:
    if os.name == "nt":
        # prioridade abaixo do normal: o tradutor usa todos os núcleos por horas; assim o resto do Windows (e a própria interface do Baixador) continua
        # respondendo, sem tirar velocidade do tradutor quando o computador está livre. O Ollama é outro processo e não é afetado.
        abaixo_do_normal = getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0x00004000)
        return {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP | abaixo_do_normal}
    return {"start_new_session": True}


def _matar(proc: "subprocess.Popen[str]") -> None:
    """Encerra o Node e tudo que ele abriu (o Tesseract roda em worker próprio)."""
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=15,
                           creationflags=subprocess.CREATE_NO_WINDOW)
        else:
            os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
    except (OSError, subprocess.SubprocessError):
        try:
            proc.kill()
        except OSError:
            pass


_NODE_OK: List[str] = []                                  # só o sucesso fica em cache: instalar o Node depois vale sem reiniciar


def _node() -> Tuple[Optional[str], str]:
    """(caminho do Node, mensagem de problema). Mensagem vazia = tudo certo."""
    if _NODE_OK:
        return _NODE_OK[0], ""
    caminho = shutil.which("node")
    if not caminho:
        return None, "O Node.js não foi encontrado. Instale a versão LTS em https://nodejs.org e reabra o programa."
    try:
        saida = subprocess.run([caminho, "--version"], capture_output=True, text=True, timeout=15,
                               **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {})).stdout
        m = re.match(r"v(\d+)\.(\d+)", saida.strip())
        versao = (int(m.group(1)), int(m.group(2))) if m else (0, 0)
    except (OSError, subprocess.SubprocessError):
        return None, "Não consegui executar o Node.js. Reinstale a versão LTS em https://nodejs.org."
    if versao < NODE_MINIMO:
        return None, f"O Node.js {saida.strip()} é antigo demais; o tradutor pede {NODE_MINIMO[0]}.{NODE_MINIMO[1]} ou mais novo."
    _NODE_OK.append(caminho)
    return caminho, ""


def disponibilidade() -> Dict[str, Any]:
    """Para a aba Traduções: o sistema de tradução está instalado? `pronto` falso traz a `mensagem` com o que fazer."""
    caminho, problema = _node()
    if caminho is None:
        return {"pronto": False, "mensagem": problema}
    if not ENTRADA.is_file():
        return {"pronto": False, "mensagem": "A pasta tradutor/ do projeto está incompleta. Reinstale o programa."}
    if not (TRADUTOR / "node_modules" / "sharp").is_dir():
        return {"pronto": False, "mensagem": "Falta instalar o tradutor. Abra um terminal na pasta tradutor do projeto e rode: npm install"}
    return {"pronto": True, "mensagem": ""}


def ambiente_do_node(cfg: Optional[Dict[str, Any]] = None) -> Dict[str, str]:
    """Ambiente do processo Node: o do sistema + as chaves do .env que a tradução usa + o motor/modelo escolhidos."""
    cfg = cfg or config.ler()
    env = dict(os.environ)
    lido = ambiente.ler_env()
    for nome in config.VARIAVEIS_ENV:
        if lido.get(nome, "").strip():
            env[nome] = lido[nome].strip()
    env["TRANSLATION_ENGINE"] = config.para_execucao(cfg)["motor"]
    env["LOCAL_MODEL"] = cfg["modelo"]
    env["TRANSLATION_MODE"] = cfg.get("modo") or config.MODO_PADRAO     # fixo durante a tarefa: mudar o modo depois só vale na próxima
    env["TRADUTOR_EVENTOS"] = "1"
    env["NO_COLOR"] = "1"
    return env


def _comando(*args: str) -> List[str]:
    caminho, _ = _node()
    return [str(caminho), str(ENTRADA), *args]


def verificar(motor: Optional[str] = None, modelo: Optional[str] = None) -> Dict[str, Any]:
    """Botão "Verificar": o motor escolhido está pronto? Quem responde é o próprio Node (a mesma checagem que ele faz ao traduzir)."""
    cfg = config.ler()
    if motor in config.MOTORES:
        cfg["motor"] = motor
    if modelo in config.MODELOS:
        cfg["modelo"] = modelo
    d = disponibilidade()
    if not d["pronto"]:
        return {"pronto": False, "mensagem": d["mensagem"], "motor": cfg["motor"]}
    if cfg["motor"] == "google":                                   # o Node não participa: o que importa é o Playwright
        from baixador.traducao.google import navegador as google_nav
        falta = google_nav.disponivel()
        return {"pronto": not falta, "mensagem": falta or "Pronto: Google Tradutor (abre uma janela do navegador ao traduzir).", "motor": "google"}
    try:
        r = subprocess.run(_comando("--verificar", "--motor", config.para_execucao(cfg)["motor"]), cwd=TRADUTOR, env=ambiente_do_node(cfg),
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
                           **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}))
        resposta = json.loads(r.stdout.strip().splitlines()[-1])
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return {"pronto": False, "mensagem": "Não consegui conferir o motor de tradução.", "motor": cfg["motor"]}
    if resposta.get("ok"):
        return {"pronto": True, "mensagem": f"Pronto: {resposta.get('nome', cfg['motor'])}.", "motor": cfg["motor"]}
    return {"pronto": False, "mensagem": str(resposta.get("mensagem") or "Motor indisponível."), "motor": cfg["motor"]}


def apagar_traducao(pasta: Path) -> int:
    """Apaga a tradução de um capítulo (resultado, limpeza e restos de execução interrompida). Devolve 1 se havia resultado."""
    achou = 0
    arquivo = pasta / "traducao.json"
    if arquivo.is_file() and not arquivo.is_symlink():
        arquivo.unlink()
        achou = 1
    for nome in ("traducao", "traducao.nova", "traducao.velha"):
        alvo = pasta / nome
        if alvo.is_dir() and not alvo.is_symlink():
            shutil.rmtree(alvo)
            achou = achou or 1
    (pasta / "traducao.json.tmp").unlink(missing_ok=True)
    (pasta / "qualidade_google.json").unlink(missing_ok=True)
    return achou


# ------------------------------------------------------------------ tarefa

def _ja_traduzido(pasta: Path) -> bool:
    """traducao.json completo (formato novo, nenhuma fala com erro) já publicado no disco."""
    try:
        d = json.loads((Path(pasta) / "traducao.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return isinstance(d, dict) and bool(d.get("formato")) and int((d.get("counts") or {}).get("erro", 1) or 0) == 0


class TarefaTraducao:
    """Uma tradução (um ou vários capítulos, em sequência) por vez, em thread própria, com andamento para a interface."""

    def __init__(self) -> None:
        self._lock = threading.RLock()                     # reentrante: salvar a fila é chamado de dentro de trechos já travados
        self._thread: Optional[threading.Thread] = None
        self._parar = threading.Event()
        self._parar_item = threading.Event()
        self._pulados: set = set()
        self.estado = "ocioso"          # ocioso | executando | concluido | erro
        self.log: List[str] = []
        self.feitas = 0
        self.total = 0
        self.pasta: Optional[Path] = None
        self.erro: Optional[str] = None
        self.resumo: Optional[Dict[str, Any]] = None
        self.prontos = 0                # capítulos do lote já traduzidos, salvos e liberados para leitura
        self.aguardando = 0             # motor "web": capítulos com os textos prontos, esperando a tradução importada
        self.capitulos = 0              # capítulos do lote
        self.itens: List[Dict[str, Any]] = []   # fila mostrada na aba Traduções: {nome, rel, estado, etapa, feitas, total}
        self.inicio = 0.0
        self.fim = 0.0
        self.modo = ""                  # motor escolhido ao iniciar; mudar a configuração depois só vale na próxima
        self.avisos: List[str] = []
        self._cfg: Dict[str, Any] = {}  # configuração da última tarefa (motor/modelo): a nova tentativa reaproveita
        self._pastas: List[Path] = []   # pasta de cada item de `itens` (mesmo índice)
        self._fechada = True            # a fila já terminou de ser percorrida: não aceita mais itens
        self._arquivo_fila: Optional[Path] = None   # `dados/fila.json`: o que falta traduzir sobrevive ao fechar o programa
        self._fila_salva: Optional[str] = None
        self._ultimo_salvar = 0.0
        self._atividade = 0.0           # último sinal de vida do tradutor (linha de log ou andamento): detecta tradução travada
        self._duracoes: Dict[str, List[float]] = {}  # segundos por capítulo, por motor (estimativa de término)
        self.ao_aguardar: Optional[Any] = None   # callback(pasta): capítulo com textos prontos no motor "google" (quem traduz é outra tarefa)
        # ganchos de quem junta várias tarefas (uma por obra, ver gerenciador.py). Sem eles a tarefa funciona sozinha, como sempre.
        self.vaga: Optional[Any] = None          # semáforo compartilhado: só N capítulos rodam o Node ao mesmo tempo, somando todas as obras
        self.ao_salvar: Optional[Any] = None     # callback(): a fila mudou; quem junta as tarefas é quem grava o arquivo
        self.ao_registrar: Optional[Any] = None  # callback(mensagem): linha de log para o log geral
        self._ceder = threading.Event()          # pausar a preparação em andamento: há tradução pronta esperando
        self.urgentes: set = set()               # filas com tradução pronta esperando vaga (compartilhado entre as obras)
        self.pedir_vaga: Optional[Any] = None    # callback(): pede que uma preparação de outra obra libere a vaga

    # -- início
    def iniciar(self, pasta: Path, cfg: Optional[Dict[str, Any]] = None) -> None:
        self.iniciar_lote([pasta], cfg=cfg)

    def iniciar_lote(self, pastas: List[Path], *_ignorados: Any, cfg: Optional[Dict[str, Any]] = None, **__ignorados: Any) -> None:
        """Traduz os capítulos em sequência. Quem chama escolheu traduzir estes capítulos, então eles são refeitos do zero.
        `cfg`: motor/modelo a usar (padrão: a configuração atual); a nova tentativa passa a da tarefa original."""
        if not pastas:
            raise ErroTraducao("Nenhum conjunto para traduzir.")
        with self._lock:
            if self.estado == "executando":
                raise RuntimeError("Já existe uma tradução em andamento.")
            cfg = config.para_execucao(cfg if cfg else config.ler())
            self.estado, self.log, self.feitas, self.total = "executando", [], 0, ESCALA
            self.modo, self.avisos = self._nome_modo(cfg), []
            self.prontos, self.capitulos, self.aguardando = 0, len(pastas), 0
            lista = [Path(p) for p in pastas]
            novos = {f"{p.parent.name}/{p.name}" for p in lista}
            guardados = [(it, p) for it, p in zip(self.itens, self._pastas) if it["estado"] in ("interrompido", "falhou") and not it.get("oculto") and it["rel"] not in novos]   # fila recuperada ao abrir não se perde
            self.itens = [
                {"nome": self._nome_item(p), "rel": f"{p.parent.name}/{p.name}", "estado": "fila", "etapa": "", "feitas": 0, "total": ESCALA}
                for p in lista
            ] + [it for it, _ in guardados]
            lista += [p for _, p in guardados]
            self.inicio, self.fim = time.time(), 0.0
            self.erro, self.resumo, self.pasta = None, None, lista[0]
            self._cfg, self._pastas, self._fechada = cfg, lista, False
            self._parar, self._parar_item, self._pulados = threading.Event(), threading.Event(), set()
            self._thread = threading.Thread(target=self._rodar, args=(lista, cfg), daemon=True)   # `lista` é a mesma de `_pastas`: pode crescer
            self._thread.start()
            self._salvar_fila()

    @staticmethod
    def _assinatura(cfg: Dict[str, Any]) -> tuple:
        """Quem pode dividir a mesma fila: o motor e, no motor web, se quem traduz é o Google."""
        return (cfg.get("motor"), bool(cfg.get("google")))

    @staticmethod
    def _nome_modo(cfg: Dict[str, Any]) -> str:
        return "google" if cfg.get("google") else cfg["motor"]

    @staticmethod
    def _rel(pasta: Path) -> str:
        return f"{Path(pasta).parent.name}/{Path(pasta).name}"

    def _colocar_web(self, pastas: List[Path], importado: bool) -> int:
        """(sob a trava) Põe cada capítulo na fila usando o registro que ele JÁ tem (mesmo `rel`): só cria registro novo se não existe.
        `importado`: a tradução chegou, então quem está "aguardando" volta à fila e fura a preparação dos demais (prio).
        Sem `importado` (preparar), quem já está preparado ("aguardando") ou na fila não entra de novo. Devolve quantos entraram na fila."""
        n = 0
        pastas = list(pastas)
        for p in map(Path, pastas):
            rel = self._rel(p)
            k = next((k for k in range(len(self.itens) - 1, -1, -1) if self.itens[k]["rel"] == rel and self.itens[k]["estado"] != "refeito"), None)
            if k is None:
                item = {"nome": self._nome_item(p), "rel": rel, "estado": "fila", "etapa": "", "feitas": 0, "total": ESCALA}
                self.itens.append({**item, "prio": True} if importado else item)
                self._pastas.append(p)
                self.capitulos += 1
                n += 1
                continue
            it, est = self.itens[k], self.itens[k]["estado"]
            if est == "fila" and importado:
                it["prio"] = True                                  # já esperava na fila: passa à frente
            if est in ("fila", "traduzindo") or (est == "aguardando" and not importado):
                continue
            if est == "aguardando":
                self.aguardando = max(0, self.aguardando - 1)
            if est == "pronto":
                self.prontos = max(0, self.prontos - 1)            # ainda tem textos pendentes: o "pronto" era velho
            elif est != "falhou":
                self.capitulos += 1                                # cancelado/aguardando tinham saído da conta
            it.update(estado="fila", etapa="", feitas=0, oculto=False)
            it.pop("motivo", None)
            if importado:
                it["prio"] = True
            else:
                it.pop("prio", None)
            self._pastas[k] = p
            self._pulados.discard(k)
            n += 1
        return n

    def pausar_preparacao(self) -> bool:
        """Interrompe o capítulo que está só sendo preparado (motor web/Google). Ele volta à fila; as etapas prontas ficam no disco."""
        with self._lock:
            if self.estado != "executando" or self._cfg.get("motor") != "web" or self._ceder.is_set() or not any(
                    it["estado"] == "traduzindo" and not it.get("prio") for it in self.itens):
                return False
            self._ceder.set()
            return True

    def _ha_pronta_na_fila(self) -> bool:
        with self._lock:
            return any(it["estado"] == "fila" and it.get("prio") for it in self.itens)

    def _arrancar(self, cfg: Dict[str, Any]) -> None:
        """(sob a trava, sem tarefa rodando) Começa a thread sobre os itens que já estão na lista, sem recriá-la."""
        vivos = [it for it in self.itens if not it.get("oculto") and it["estado"] not in ("cancelado", "refeito")]
        self.estado, self.log, self.feitas, self.total, self.modo, self.avisos = "executando", [], 0, ESCALA, self._nome_modo(cfg), []
        self.prontos = sum(it["estado"] == "pronto" for it in vivos)
        self.aguardando = sum(it["estado"] == "aguardando" for it in vivos)
        self.capitulos = sum(it["estado"] not in ("aguardando", "interrompido") for it in vivos)
        self.inicio, self.fim, self.erro, self.resumo = time.time(), 0.0, None, None
        self.pasta = next((self._pastas[k] for k, it in enumerate(self.itens) if it["estado"] == "fila"), self._pastas[0])
        self._cfg, self._fechada, self._atividade = cfg, False, time.time()
        self._parar, self._parar_item, self._pulados = threading.Event(), threading.Event(), set()
        self._thread = threading.Thread(target=self._rodar, args=(self._pastas, cfg), daemon=True)   # `_pastas` é a mesma lista dos itens: pode crescer
        self._thread.start()
        self._salvar_fila()

    def iniciar_ou_enfileirar_web(self, pastas: List[Path], importado: bool = True, google: bool = False) -> int:
        """Motor web: põe capítulos na fila da tarefa web, sempre no registro que já existe (sem duplicar). Com uma preparação web em
        andamento, entram na fila dela (importados furam a fila, depois do capítulo que está sendo preparado agora, que nunca é
        interrompido). Sem tarefa rodando, uma nova começa MANTENDO os registros anteriores. Com outro motor rodando, levanta RuntimeError."""
        with self._lock:
            if self.estado == "executando":
                if self._assinatura(self._cfg) != ("web", google) or self._fechada or self._parar.is_set():
                    raise RuntimeError("Já existe uma tradução em andamento.")
                self._colocar_web(pastas, importado)
                if importado:
                    self.pausar_preparacao()
                self._salvar_fila()
                return len(pastas)
            if self._colocar_web(pastas, importado):
                self._arrancar({**config.ler(), "motor": "web", **({"google": True} if google else {})})
        return len(pastas)

    def adicionar(self, pastas: List[Path], cfg: Optional[Dict[str, Any]] = None) -> int:
        """Pedir mais capítulos com uma tradução (mesmo motor) em andamento: entram no fim da fila dela, sem interromper nada nem repetir quem
        já está lá. Sem tarefa rodando, começa uma nova (só os itens "aguardando"/"interrompido" da anterior continuam na lista).
        Motor diferente do que está rodando: RuntimeError."""
        cfg = config.para_execucao(cfg if cfg else config.ler())
        with self._lock:
            if self.estado == "executando":
                if self._assinatura(self._cfg) != self._assinatura(cfg) or self._fechada or self._parar.is_set():
                    raise RuntimeError("Já existe uma tradução em andamento.")
                self._colocar_web(pastas, False)
                self._salvar_fila()
                return len(pastas)
            if not pastas:
                raise ErroTraducao("Nenhum conjunto para traduzir.")
            if cfg["motor"] != "web":
                manter = [k for k, it in enumerate(self.itens) if it["estado"] in ("aguardando", "interrompido")]
                self.itens, self._pastas = [self.itens[k] for k in manter], [self._pastas[k] for k in manter]
            if self._colocar_web(pastas, False):
                self._arrancar(cfg)
        return len(pastas)

    def preparar_web(self, pastas: List[Path]) -> int:
        """Preparar textos para a IA web: capítulos novos entram na preparação existente (ou começam uma), sem refazer os já preparados."""
        return self.iniciar_ou_enfileirar_web(pastas, importado=False)

    def rels_ativos(self) -> set:
        """Capítulos que a tarefa está processando ou vai processar (fila/traduzindo): só estes não podem ser apagados agora."""
        with self._lock:
            return {it["rel"] for it in self.itens if self.estado == "executando" and it["estado"] in ("fila", "traduzindo")}

    def rels_em_preparacao(self) -> set:
        with self._lock:
            return {it["rel"] for it in self.itens if not it.get("oculto") and it["estado"] in ("fila", "traduzindo", "aguardando", "interrompido")}

    # -- fila persistente (`dados/fila.json`)
    def usar_arquivo_fila(self, arquivo: Path, raiz: Path) -> int:
        """Liga a persistência e recupera o que a execução anterior deixou: capítulos que estavam na fila ou sendo traduzidos viram
        "interrompido" (nada roda sozinho; a pessoa escolhe retomar ou remover). Devolve quantos voltaram."""
        self._arquivo_fila = Path(arquivo)
        try:
            self._duracoes = {k: [float(x) for x in v][-30:] for k, v in json.loads(self._arquivo_fila.with_name("historico_traducao.json").read_text(encoding="utf-8")).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            self._duracoes = {}
        try:
            dados = json.loads(self._arquivo_fila.read_text(encoding="utf-8"))
            itens = dados["itens"]
            motor = dados["motor"] if dados.get("motor") in config.MOTORES else config.MOTOR_PADRAO
            modelo = dados["modelo"] if dados.get("modelo") in config.MODELOS else config.MODELO_PADRAO
        except (OSError, ValueError, KeyError, TypeError):
            return 0
        return self.restaurar(itens, motor, modelo, raiz)

    def restaurar(self, itens: Any, motor: str, modelo: str, raiz: Path) -> int:
        """Recoloca na lista (como "interrompido"/"falhou") os itens guardados. Quem junta várias obras chama isto uma vez por obra."""
        n = 0
        with self._lock:
            if self.estado == "executando":
                return 0
            ja = {it["rel"] for it in self.itens if it["estado"] in ("fila", "traduzindo", "interrompido")}
            for r in itens if isinstance(itens, list) else []:
                rel = str(r.get("rel", "")) if isinstance(r, dict) else ""
                pasta = Path(raiz) / rel
                if not rel or rel in ja or ".." in Path(rel).parts or not pasta.is_dir():
                    continue
                ja.add(rel)
                if r.get("estado") == "falhou":                      # falha guardada: continua aparecendo, com o motivo, e dá para tentar de novo
                    self.itens.append({"nome": self._nome_item(pasta), "rel": rel, "estado": "falhou", "etapa": "", "feitas": ESCALA, "total": ESCALA, "motivo": str(r.get("motivo") or "Falhou antes de fechar o programa.")[:500]})
                else:
                    onde = str(r.get("etapa") or "")[:80]             # onde parou: a retomada pula o que já está pronto no disco (cada etapa e cada lote traduzido têm cache)
                    self.itens.append({"nome": self._nome_item(pasta), "rel": rel, "estado": "interrompido", "retomado": True, "etapa": "Interrompido ao fechar o programa" + (f" (parou em: {onde})" if onde else ""), "feitas": 0, "total": ESCALA})
                self._pastas.append(pasta)
                n += 1
            if n:
                self._cfg = config.para_execucao({"motor": motor, "modelo": modelo})
                self.modo = self._nome_modo(self._cfg)
            self._fila_salva = self._instantaneo_da_fila()
        return n

    def _instantaneo_da_fila(self) -> str:
        pend = []
        for it in self.itens:
            if it.get("oculto") or (it["estado"] not in ("fila", "traduzindo", "interrompido", "falhou") and not (it["estado"] == "cancelado" and it.get("parada"))):
                continue
            r = {"rel": it["rel"]}
            if it["estado"] == "falhou":
                r.update(estado="falhou", motivo=str(it.get("motivo") or "")[:500])
            elif it["estado"] == "traduzindo":
                r["etapa"] = re.sub(r"\s*\(\d+/\d+\)$", "", str(it.get("etapa") or ""))   # só o nome da etapa: o contador mudaria a cada página
            elif it["estado"] == "interrompido":
                m = re.search(r"parou em: (.+)\)$", str(it.get("etapa") or ""))
                if m:
                    r["etapa"] = m.group(1)
            pend.append(r)
        return json.dumps({"versao": 2, "motor": ("google" if self._cfg.get("google") else self._cfg.get("motor")) or self.modo or config.MOTOR_PADRAO, "modelo": self._cfg.get("modelo") or config.MODELO_PADRAO, "itens": pend} if pend else {}, ensure_ascii=False, indent=1)

    def _salvar_fila(self) -> None:
        """Grava o que falta fazer, só quando mudou (andamento de uma fala não grava nada). Falha ao gravar nunca derruba a tradução."""
        if self.ao_salvar is not None:
            self.ao_salvar()                               # sem trava aqui: o gerenciador grava depois, em outra thread
            return
        if self._arquivo_fila is None:
            return
        with self._lock:
            conteudo = self._instantaneo_da_fila()
            if conteudo == self._fila_salva:
                return
            try:
                if conteudo == "{}":
                    self._arquivo_fila.unlink(missing_ok=True)
                else:
                    duravel.gravar_texto(self._arquivo_fila, conteudo)      # fsync + troca atômica: queda de energia não deixa a fila truncada
                self._fila_salva = conteudo
                self._ultimo_salvar = time.time()
            except OSError:
                pass

    def retomar(self, rels: Any = None) -> int:
        """Põe de volta na fila os capítulos "interrompido" (todos, ou só os `rels`). Com tradução rodando, só do mesmo motor. Devolve quantos."""
        with self._lock:
            alvo = [k for k, it in enumerate(self.itens) if it["estado"] == "interrompido" and (not rels or it["rel"] in rels)]
            if not alvo:
                return 0
            cfg = config.para_execucao({**config.ler(), **{k: v for k, v in self._cfg.items() if k in ("motor", "modelo")}} if self._cfg else config.ler())
            if self._cfg.get("google"):
                cfg["motor"], cfg["google"] = "web", True
            if self.estado == "executando":
                if self._assinatura(self._cfg) != self._assinatura(cfg) or self._fechada or self._parar.is_set():
                    raise RuntimeError("Já existe uma tradução em andamento.")
            for k in alvo:
                self.itens[k].update(estado="fila", etapa="", feitas=0)
                self._pulados.discard(k)
                self.capitulos += 1
            if self.estado != "executando":
                self._arrancar(cfg)
            else:
                self._salvar_fila()
            return len(alvo)

    def remover_interrompido(self, rel: str) -> bool:
        with self._lock:
            for it in self.itens:
                if it["rel"] == rel and it["estado"] == "interrompido":
                    it.update(estado="cancelado", oculto=True)       # só esconde: o índice da lista não muda
                    self._salvar_fila()
                    return True
        return False

    @staticmethod
    def _nome_item(pasta: Path) -> str:
        return f"{pasta.parent.name} · {pasta.name}" if pasta.parent.name and pasta.parent != pasta else pasta.name

    # -- controle
    def parar(self) -> None:
        self._parar.set()

    def cancelar_item(self, rel: str) -> str:
        """Cancela SÓ um capítulo da fila: "fila" (nunca começa) ou "andamento" (para este e segue para o próximo).
        Devolve "" se não está na fila, já terminou ou é a única tradução (use Cancelar)."""
        with self._lock:
            if self.estado != "executando" or self._parar.is_set():
                return ""
            for k, it in enumerate(self.itens):
                if it.get("rel") != rel:
                    continue
                if it["estado"] == "fila":
                    it["estado"] = "cancelado"
                    self._pulados.add(k)
                    self.capitulos = max(0, self.capitulos - 1)
                    self._salvar_fila()
                    return "fila"
                if it["estado"] == "traduzindo" and len(self.itens) > 1:
                    self._parar_item.set()
                    return "andamento"
        return ""

    def tentar_novamente(self, rel: Any = "") -> int:
        """Refaz os capítulos da tarefa que terminaram cancelados ou com erro (só o `rel`, se informado). Devolve quantos.

        Reaproveita a pasta de cada item e o motor/modelo da tarefa original. Com uma tradução em andamento, os capítulos
        entram no fim da fila dela (nada que está rodando é interrompido); sem tradução em andamento, começa uma nova só com eles.
        Um capítulo que já está na fila ou sendo traduzido nunca entra duas vezes."""
        alvo = {rel} if isinstance(rel, str) and rel else set(rel or [])      # um capítulo, vários ou (vazio) todos
        with self._lock:
            ativos = {it["rel"] for it in self.itens if it["estado"] in ("fila", "traduzindo")}
            novos: List[Tuple[int, Path]] = []
            for k, it in enumerate(self.itens):
                if it["estado"] not in ("cancelado", "falhou") or it.get("oculto") or (alvo and it["rel"] not in alvo):
                    continue
                if it["rel"] in ativos or not self._pastas[k].is_dir():
                    continue
                ativos.add(it["rel"])
                novos.append((k, self._pastas[k]))
            if not novos:
                raise ErroTraducao("Não há capítulo cancelado ou com erro para tentar de novo.")
            if self.estado == "executando":
                if self._fechada or self._parar.is_set():
                    raise RuntimeError("A tradução está terminando ou sendo cancelada. Tente de novo em instantes.")
                for k, pasta in novos:
                    if self.itens[k]["estado"] == "cancelado":
                        self.capitulos += 1                        # o cancelamento tinha tirado este capítulo da conta
                    self.itens[k]["estado"] = "refeito"            # fica no histórico, mas não volta a ser oferecido
                    self.itens.append({"nome": self._nome_item(pasta), "rel": self.itens[k]["rel"], "estado": "fila", "etapa": "", "feitas": 0, "total": ESCALA})
                    self._pastas.append(pasta)
                return len(novos)
            cfg, pastas = dict(self._cfg), [p for _, p in novos]
        self.iniciar_lote(pastas, cfg=cfg)                          # outra tarefa pode ter começado agora: levanta RuntimeError (409)
        return len(pastas)

    def limpar_registros(self, estados: Any) -> int:
        """Tira da lista os registros já encerrados em `estados` ("cancelado", "pronto"). Devolve quantos.

        Só esconde registros: nenhum arquivo é tocado, e itens na fila, em andamento ou com erro nunca saem. Os itens ficam
        na memória (marcados `oculto`) para não deslocar os índices que a tarefa em andamento usa; a tarefa já terminada, sem
        mais nada para mostrar, volta ao estado "ocioso"."""
        validos = {"cancelado", "pronto"} & set(estados or [])
        if not validos:
            raise ErroTraducao("Escolha o que limpar: cancelados ou traduzidos.")
        with self._lock:
            n = 0
            for it in self.itens:
                if it["estado"] in validos and not it.get("oculto"):
                    it["oculto"] = True
                    n += 1
            if self.estado != "executando" and all(it.get("oculto") or it["estado"] == "refeito" for it in self.itens):
                self.itens, self._pastas = [], []
                self.estado, self.erro, self.resumo = "ocioso", None, None
                self.feitas = self.total = self.prontos = self.capitulos = 0
            return n

    # -- retomar o que parou
    def _sem_andamento(self) -> Optional[int]:
        """Segundos sem nenhum sinal do tradutor, só quando há um capítulo sendo traduzido e o tempo passou de TRAVADA_S; senão None."""
        if self.estado != "executando" or self._parar.is_set() or not self._atividade or not any(it["estado"] == "traduzindo" for it in self.itens):
            return None
        parado = int(time.time() - self._atividade)
        return parado if parado >= TRAVADA_S else None

    def retomar_paradas(self, rels: Any = None, recomecar: bool = False) -> Dict[str, int]:
        """Botão "Retomar traduções": volta para a fila, sem duplicar, o que parou: interrompidos (programa fechado), cancelados e com erro
        (só os `rels`, se informado) e o capítulo travado em andamento. O que já está pronto nunca é tocado. A retomada continua de onde parou
        (etapas e lotes prontos ficam em cache no disco). `recomecar`: antes, descarta só os restos da tentativa interrompida (`traducao.nova`);
        a tradução já publicada do capítulo continua valendo até a nova ficar pronta."""
        with self._lock:
            quais = [it for it in self.itens if not it.get("oculto") and it.get("rel") and (not rels or it["rel"] in rels)]
            travado = self._sem_andamento() is not None
            if recomecar:
                for k, it in enumerate(self.itens):
                    if it in quais and (it["estado"] in ("interrompido", "cancelado", "falhou") or (travado and it["estado"] == "traduzindo")) and self._pastas[k].is_dir():
                        resto = self._pastas[k] / "traducao.nova"
                        if resto.is_dir() and not resto.is_symlink() and it["estado"] != "traduzindo":
                            shutil.rmtree(resto, ignore_errors=True)
            n_parados = sum(it["estado"] == "interrompido" for it in quais)
            n_refazer = sum(it["estado"] in ("cancelado", "falhou") for it in quais)
            out = {"retomados": 0, "refeitos": 0, "travados": 0}
            if n_parados:
                out["retomados"] = self.retomar([it["rel"] for it in quais if it["estado"] == "interrompido"])
            if n_refazer:
                try:
                    out["refeitos"] = self.tentar_novamente([it["rel"] for it in quais if it["estado"] in ("cancelado", "falhou")])
                except ErroTraducao:
                    pass
            if travado:                                         # o Node não dá sinal há muito tempo: encerra e põe o capítulo no fim da fila
                for it in self.itens:
                    if it["estado"] == "traduzindo" and it in quais:
                        it["reenfileirar"] = True
                        self._parar_item.set()
                        out["travados"] += 1
            return out

    # -- andamento
    def _registrar(self, mensagem: str) -> None:
        with self._lock:
            self._atividade = time.time()
            if len(self.log) < 2000:
                self.log.append(mensagem)
        if self.ao_registrar is not None:
            self.ao_registrar(mensagem)
        if mensagem.startswith(("Erro", "O Ollama", "O modelo", "A tradução", "Não foi possível")):
            print(f"[tradução] {mensagem}", file=sys.stderr, flush=True)

    def registrar(self, mensagem: str) -> None:
        self._registrar(mensagem)

    def preparando(self) -> bool:
        """Ainda há capítulos sendo preparados (quem traduz fora do Node pode receber mais)."""
        with self._lock:
            return self.estado == "executando" and not self._fechada

    def anotar_etapa(self, rel: str, etapa: str) -> None:
        """Etapa mostrada no item (ex.: "Google: bloco 2/5") por quem traduz fora do Node. Só altera item aguardando; nunca grava a fila."""
        with self._lock:
            for it in self.itens:
                if it["rel"] == rel and it["estado"] == "aguardando":
                    it["etapa"] = etapa[:120]

    def _item(self, indice: int, **campos: Any) -> None:
        with self._lock:
            self._atividade = time.time()
            if 0 <= indice < len(self.itens):
                self.itens[indice].update(campos)
                if "estado" in campos:
                    self._salvar_fila()
                elif "etapa" in campos and time.time() - self._ultimo_salvar >= 2.0:   # a etapa em andamento também é guardada, no máximo a cada 2 s
                    self._salvar_fila()

    def _atualizar_global(self, indice: int, fracao: float) -> None:
        with self._lock:
            ativos = [i for i in self.itens if i["estado"] not in ("cancelado", "refeito", "interrompido")]
            if not ativos:
                return
            soma = 0.0
            for k, it in enumerate(self.itens):
                if it["estado"] in ("cancelado", "refeito", "interrompido"):
                    continue
                soma += 1.0 if it["estado"] in ("pronto", "falhou", "aguardando") else (fracao if k == indice else it["feitas"] / ESCALA)
            self.feitas = int(ESCALA * soma / len(ativos))

    def _encerrar_fila(self, pendente: str, por_erro: bool = False) -> None:
        with self._lock:
            self._fechada = True
            for it in self.itens:
                if it["estado"] in ("fila", "traduzindo"):
                    it["estado"] = pendente
                    if pendente == "cancelado" and por_erro:
                        it["parada"] = True                         # a fila parou por erro (não por "Cancelar tradução"): sobrevive ao fechar o programa e dá para retomar
            self.fim = time.time()
            self._salvar_fila()

    def _liberar_pronto(self, pasta: Path) -> None:
        from baixador.biblioteca import acervo as biblioteca

        biblioteca.esquecer_versao()

    def _liberar(self, pasta: Path) -> None:
        """Capítulo traduzido e salvo: a biblioteca (notebook e celular) passa a vê-lo agora, sem esperar o resto do lote."""
        from baixador.biblioteca import acervo as biblioteca

        biblioteca.esquecer_versao()
        with self._lock:
            self.prontos += 1
            prontos, total = self.prontos, self.capitulos
        self._registrar(f"✔ {pasta.name} traduzido e liberado para leitura ({prontos}/{total}).")

    # -- execução
    def _rodar(self, pastas: List[Path], cfg: Dict[str, Any]) -> None:
        with energia.acordado():                                 # o notebook não suspende no meio da fila (e volta ao normal ao terminar/falhar)
            self._rodar_fila(pastas, cfg)

    def _registrar_duracao(self, motor: str, segundos: float) -> None:
        with self._lock:
            historico = self._duracoes.setdefault(motor, [])
            historico.append(round(segundos, 1))
            del historico[:-30]
            if self._arquivo_fila is not None:
                try:
                    alvo = self._arquivo_fila.with_name("historico_traducao.json")
                    alvo.parent.mkdir(parents=True, exist_ok=True)
                    tmp = alvo.with_suffix(".tmp")
                    tmp.write_text(json.dumps(self._duracoes, indent=1), encoding="utf-8")
                    os.replace(tmp, alvo)
                except OSError:
                    pass

    def _estimativa(self) -> Optional[int]:
        """Segundos restantes estimados (mediana dos últimos capítulos deste motor × o que falta). Só uma estimativa; None sem histórico."""
        if self.estado != "executando" or self._parar.is_set():
            return None
        historico = sorted(self._duracoes.get(self.modo) or [])
        if not historico:
            return None
        mediana = historico[len(historico) // 2]
        faltam = sum(it["estado"] == "fila" for it in self.itens)
        atual = next((it for it in self.itens if it["estado"] == "traduzindo"), None)
        return round(mediana * (faltam + ((1 - min(1.0, atual["feitas"] / max(1, atual["total"]))) if atual else 0)))

    def _rodar_fila(self, pastas: List[Path], cfg: Dict[str, Any]) -> None:
        falas = revisar = erros = 0
        falhas: List[Dict[str, str]] = []
        try:
            d = disponibilidade()
            if not d["pronto"]:
                raise ErroTraducao(d["mensagem"])
            env = ambiente_do_node(cfg)
            self._registrar(f"Motor: {config.MOTORES['google' if cfg.get('google') else cfg['motor']]} ({IDIOMAS}).")
            indice = -1
            while True:
                with self._lock:
                    fila = [k for k, it in enumerate(self.itens) if it["estado"] == "fila"]
                    if not fila:                                   # a lista pode crescer (nova tentativa): fecha sob a trava
                        self._fechada = True
                        break
                    indice = min(fila, key=lambda k: (not self.itens[k].get("prio"), k))   # tradução importada (prio) antes da preparação dos demais
                pasta = pastas[indice]
                if self._parar.is_set():
                    raise ErroTraducao("Tradução cancelada.")
                with self._lock:
                    if indice in self._pulados:                    # cancelado da fila antes de começar
                        continue
                    self._parar_item.clear()
                if self.itens[indice].get("retomado") and _ja_traduzido(pasta):   # terminou um instante antes da queda: não refaz (o Node roda com --refazer)
                    self._registrar(f"{pasta.name}: já estava traduzido no disco; nada a refazer.")
                    self._item(indice, estado="pronto", etapa="", feitas=ESCALA)
                    with self._lock:
                        self.prontos += 1
                    self._liberar_pronto(pasta)
                    continue
                if self.vaga is not None and not self._esperar_vaga(indice):
                    continue                                       # cancelado da fila (ou tradução pronta chegou) enquanto esperava a vez
                try:
                    with self._lock:
                        if not self.itens[indice].get("prio") and self._ha_pronta_na_fila():
                            continue
                        self._ceder.clear()
                        self._item(indice, estado="traduzindo", etapa="Preparando")
                    self._registrar(f"== {pasta.name} ==")
                    t0 = time.time()
                    desfecho, dados = self._capitulo(indice, pasta, env)
                finally:
                    if self.vaga is not None:
                        self.vaga.release()
                if desfecho in ("pronto", "aguardando"):
                    self._registrar_duracao(cfg["motor"], time.time() - t0)
                if desfecho == "cedeu":
                    self._ceder.clear()
                    self._registrar(f"{pasta.name}: preparação pausada para processar primeiro as traduções prontas; continua depois.")
                    self._item(indice, estado="fila", etapa="Pausado: traduções prontas primeiro", feitas=0)
                    continue
                if desfecho == "cancelado":
                    if self._parar.is_set():
                        raise ErroTraducao("Tradução cancelada.")
                    self._registrar(f"{pasta.name}: cancelado; a fila continua. O que já foi feito fica salvo e a próxima tradução retoma dali.")
                    self._item(indice, estado="cancelado", etapa="")
                    with self._lock:
                        self.capitulos = max(0, self.capitulos - 1)
                        if self.itens[indice].pop("reenfileirar", False):     # estava travado: volta ao fim da fila e segue de onde parou
                            self.itens[indice]["estado"] = "refeito"
                            self.itens.append({"nome": self._nome_item(pasta), "rel": self.itens[indice]["rel"], "estado": "fila", "etapa": "", "feitas": 0, "total": ESCALA})
                            self._pastas.append(pasta)
                            self.capitulos += 1
                    self._parar_item.clear()
                    continue
                if desfecho == "aguardando":                       # motor "web": textos prontos, a tradução vem de fora
                    self._registrar(f"{pasta.name}: {dados.get('textos', 0)} texto(s) prontos para levar à IA na web ({dados.get('importadas', 0)} já importados).")
                    self._item(indice, estado="aguardando", etapa="", feitas=ESCALA)
                    with self._lock:
                        self.aguardando += 1
                        self.capitulos = max(0, self.capitulos - 1)       # não conta como "pronto para ler"
                    self._atualizar_global(indice, 1.0)
                    if cfg.get("google") and self.ao_aguardar:         # o Google traduz em outra thread, enquanto a preparação segue
                        try:
                            self.ao_aguardar(pasta)
                        except Exception as erro:  # noqa: BLE001 — a fila de preparação não pode cair por causa dele
                            self._registrar(f"Não foi possível iniciar o Google Tradutor: {str(erro)[:160]}")
                    continue
                if desfecho == "falhou":
                    self._registrar(f"{pasta.name}: {dados['mensagem']}")
                    falhas.append({"imagem": pasta.name, "motivo": dados["mensagem"]})
                    self._item(indice, estado="falhou", etapa="", motivo=dados["mensagem"], feitas=ESCALA)
                    if dados.get("abortar"):
                        raise _AbortarFila(dados["mensagem"])
                    continue
                falhas[:] = [f for f in falhas if f["imagem"] != pasta.name]     # tentou de novo e deu certo: não é mais falha
                self._item(indice, estado="pronto", etapa="", feitas=ESCALA)
                self._atualizar_global(indice, 1.0)
                self._liberar(pasta)
                historico.anotar_capitulo(pasta, traduzido=True)
                c = dados.get("contagens") or {}
                falas += int(dados.get("falas") or 0)
                revisar += int(c.get("revisar") or 0)
                erros += int(c.get("erro") or 0)
            if falhas and self.prontos == 0 and not self.aguardando:                       # nenhum capítulo ficou pronto: isso é erro, não "concluído"
                raise ErroTraducao(falhas[0]["motivo"] if len(falhas) == 1 else f"Nenhum capítulo foi traduzido. {falhas[0]['motivo']}")
            self._encerrar_fila("cancelado")
            with self._lock:
                self.estado, self.feitas = "concluido", ESCALA
                self.resumo = {"capitulos": self.prontos, "falas": falas, "revisar": revisar, "erros": erros, "falhas": falhas, "aguardando": self.aguardando}
            self._registrar(f"Concluído: {falas} fala(s) em {self.prontos} capítulo(s); {revisar} para revisar, {erros} com erro."
                            + (f" {self.aguardando} capítulo(s) esperam a tradução {'do Google Tradutor' if cfg.get('google') else 'da IA na web'}." if self.aguardando else ""))
        except _AbortarFila as erro:
            self._encerrar_fila("cancelado", por_erro=True)
            with self._lock:
                self.estado, self.erro = "erro", str(erro)
        except ErroTraducao as erro:
            self._encerrar_fila("cancelado", por_erro=not self._parar.is_set())
            with self._lock:
                self.estado, self.erro = "erro", str(erro)
            self._registrar(str(erro))
        except Exception as erro:  # noqa: BLE001 — a thread nunca morre calada
            import traceback

            traceback.print_exc()
            self._encerrar_fila("falhou")
            mensagem = f"Erro inesperado ({erro.__class__.__name__}: {str(erro)[:160]})."
            with self._lock:
                self.estado, self.erro = "erro", mensagem
            self._registrar(mensagem)

    def _esperar_vaga(self, indice: int) -> bool:
        """Com várias obras traduzindo, só `vaga` capítulos usam o tradutor ao mesmo tempo (memória e Ollama não aguentam todos). Espera a vez
        mostrando isso no item. True = vaga em mãos (quem chamou libera); False = o capítulo foi cancelado na espera (nada a liberar)."""
        prio = bool(self.itens[indice].get("prio"))
        avisou = False
        try:
            # quem só vai preparar deixa a vaga para quem já tem tradução pronta
            while not ((prio or not self.urgentes) and self.vaga.acquire(blocking=False)):
                if not avisou:
                    avisou = True
                    self._item(indice, etapa="Aguardando vaga (outra obra está sendo traduzida)")
                if prio:
                    self.urgentes.add(self)
                    if self.pedir_vaga is not None:
                        self.pedir_vaga()
                if self._parar.wait(0.3):
                    raise ErroTraducao("Tradução cancelada.")
                with self._lock:
                    if indice in self._pulados or (not prio and self._ha_pronta_na_fila()):
                        return False
        finally:
            self.urgentes.discard(self)
        with self._lock:
            if indice in self._pulados or self._parar.is_set():
                self.vaga.release()
                if self._parar.is_set():
                    raise ErroTraducao("Tradução cancelada.")
                return False
        return True

    def _capitulo(self, indice: int, pasta: Path, env: Dict[str, str]) -> Tuple[str, Dict[str, Any]]:
        """Roda o Node num capítulo. Devolve ("pronto" | "cancelado" | "falhou", dados)."""
        fracoes: Dict[str, float] = {k: 0.0 for k in PESOS}
        # caminho absoluto: o Node roda dentro de tradutor/, então um caminho relativo apontaria para o lugar errado
        comando = _comando("--capitulo", str(Path(pasta).resolve()), "--motor", env["TRANSLATION_ENGINE"], "--refazer")
        origem = idioma.do_capitulo(pasta)
        if origem != idioma.PADRAO:                           # inglês: a linha de comando é a de sempre
            comando += ["--origem", origem]
            self._registrar(f"Idioma original desta obra: {idioma.IDIOMAS[origem]}.")
        proc = subprocess.Popen(
            comando, cwd=TRADUTOR, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace", bufsize=1, **_opcoes_processo(),
        )
        fim = threading.Event()

        def vigiar() -> None:                                 # cancelar = encerrar o Node; o que já foi feito fica no disco
            while not fim.wait(0.2):
                if self._parar.is_set() or self._parar_item.is_set() or self._ceder.is_set():
                    _matar(proc)
                    return

        threading.Thread(target=vigiar, daemon=True).start()
        pronto: Dict[str, Any] = {}
        aguardando: Optional[Dict[str, Any]] = None
        erro_evento: Optional[Dict[str, Any]] = None
        ultimas: Deque[str] = deque(maxlen=8)
        try:
            assert proc.stdout is not None
            for linha in proc.stdout:
                linha = linha.rstrip("\r\n")
                if not linha.startswith("@@"):
                    if linha.strip():
                        self._registrar(linha)
                        ultimas.append(linha)
                    continue
                try:
                    ev = json.loads(linha[2:])
                except ValueError:
                    continue
                if ev.get("evento") == "pronto":
                    pronto = ev
                elif ev.get("evento") == "aguardando":
                    aguardando = ev
                elif ev.get("evento") == "erro":
                    erro_evento = ev
                self._evento(indice, ev, fracoes)
            proc.wait()
        finally:
            fim.set()
            if proc.poll() is None:
                _matar(proc)
                proc.wait()
            if proc.stdout is not None:
                proc.stdout.close()
        if self._parar.is_set() or self._parar_item.is_set():
            return "cancelado", {}
        if self._ceder.is_set() and proc.returncode != 0:       # se já tinha terminado, o resultado vale
            return "cedeu", {}
        if proc.returncode == 0 and aguardando is not None and erro_evento is None:
            return "aguardando", aguardando
        if proc.returncode == 0 and (pronto or erro_evento is None):
            return "pronto", pronto
        mensagem = (erro_evento or {}).get("mensagem") or (ultimas[-1] if ultimas else f"O tradutor terminou com erro (código {proc.returncode}).")
        return "falhou", {"mensagem": str(mensagem), "abortar": bool((erro_evento or {}).get("abortar"))}

    def _evento(self, indice: int, ev: Dict[str, Any], fracoes: Dict[str, float]) -> None:
        etapa = ev.get("etapa")
        if ev.get("evento") == "etapa" and etapa in PESOS:
            if ev.get("estado") in ("fim", "pulada"):
                fracoes[etapa] = 1.0
            elif ev.get("estado") == "inicio":
                self._item(indice, etapa=ROTULOS[etapa])
        elif "feitas" in ev and etapa in PESOS and ev.get("total"):
            feitas, total, falas = float(ev["feitas"]), float(ev["total"]), ev.get("falas")
            if ev.get("pagina") and isinstance(falas, list) and len(falas) == 2 and falas[1]:  # limpeza: página atual e fala atual
                feitas += max(0.0, min(1.0, (float(falas[0]) - 1) / float(falas[1])))
                rotulo = f"{ROTULOS[etapa]} (página {int(ev['pagina'])}/{int(total)}, fala {int(falas[0])}/{int(falas[1])})"
            else:
                rotulo = f"{ROTULOS[etapa]} ({int(feitas)}/{int(total)})"
            fracoes[etapa] = min(1.0, max(0.0, feitas / total))
            self._item(indice, etapa=rotulo)
        else:
            return
        fracao = sum(PESOS[e] * f for e, f in fracoes.items())
        self._item(indice, feitas=int(ESCALA * fracao))
        self._atualizar_global(indice, fracao)

    def instantaneo(self, desde_log: int = 0) -> Dict[str, Any]:
        with self._lock:
            return {
                "estado": self.estado, "erro": self.erro, "feitas": self.feitas, "total": self.total,
                "log": self.log[desde_log:], "log_total": len(self.log), "resumo": self.resumo,
                "prontos": self.prontos, "capitulos": self.capitulos, "aguardando": self.aguardando, "modo": self.modo,
                "cancelando": self.estado == "executando" and self._parar.is_set(), "avisos": list(self.avisos), "eta": self._estimativa(),
                "sem_andamento": self._sem_andamento(), "itens": [dict(i) for i in self.itens if not i.get("oculto")], "inicio": self.inicio, "fim": self.fim, "agora": time.time(),
                "dependencias": disponibilidade(),
            }


def traduzir_pasta_cli(pasta: Path, informar: Any = print) -> Dict[str, Any]:
    """`python -m baixador --traduzir PASTA`: traduz um capítulo e mostra o andamento no terminal."""
    tarefa = TarefaTraducao()
    tarefa.iniciar(pasta)
    visto = 0
    try:
        while True:
            foto = tarefa.instantaneo(visto)
            for linha in foto["log"]:
                informar(linha)
            visto = foto["log_total"]
            if foto["estado"] != "executando":
                break
            time.sleep(0.5)
    except KeyboardInterrupt:
        tarefa.parar()
        raise
    if foto["estado"] == "erro":
        raise ErroTraducao(foto["erro"] or "A tradução falhou.")
    if (foto["resumo"] or {}).get("falhas"):
        raise ErroTraducao(foto["resumo"]["falhas"][0]["motivo"])
    return {"falas": int((foto["resumo"] or {}).get("falas") or 0)}
