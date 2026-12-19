"""Configuração da tradução (arquivo `dados/traducao.json`): qual motor usar e, no motor local, qual modelo do Ollama.

Os motores são os do projeto Tradução. A escolha é sempre explícita e fica gravada aqui; nada troca de motor sozinho.
"""

from __future__ import annotations

import json
import os
import threading
from typing import Any, Dict

from baixador import configuracao

ARQUIVO = configuracao.DADOS / "traducao.json"
MOTOR_PADRAO = "local"
MOTORES = {
    "local": "TranslateGemma via Ollama (local, grátis) — padrão",
    "mymemory": "MyMemory (na nuvem, grátis; tradução literal, qualidade básica)",
    "web": "IA na web (manual): você copia os textos, traduz no ChatGPT/Gemini/Claude e importa de volta; sem API nem chave",
    "google": "Google Tradutor (pelo navegador, automático; sem API nem chave; abre uma janela do navegador)",
}
MODO_PADRAO = "normal"
MODOS = {                                                    # só vale para o motor local; vale para as próximas traduções
    "normal": "Normal (qualidade de sempre)",
    "velocidade": "Velocidade (mais rápido; qualidade um pouco menor)",
}
MODELO_PADRAO = "translategemma:4b"
MODELOS = {                                                  # só vale para o motor local (baixe com `ollama pull <nome>`)
    MODELO_PADRAO: "TranslateGemma 4B (padrão)",
    "translategemma:12b": "TranslateGemma 12B (melhor, mas bem mais lento e pesado)",
}
# Variáveis do .env que o sistema de tradução lê (as demais do .env não são passadas para ele).
VARIAVEIS_ENV = ("DEEPL_API_KEY", "GEMINI_API_KEY", "GEMINI_MODEL", "MYMEMORY_EMAIL", "OLLAMA_URL")
_trava = threading.Lock()


def ler() -> Dict[str, Any]:
    """Configuração atual, sempre válida (arquivo ausente, corrompido ou de versão antiga = padrões)."""
    dados: Dict[str, Any] = {}
    try:
        lido = json.loads(ARQUIVO.read_text(encoding="utf-8"))
        dados = lido if isinstance(lido, dict) else {}
    except (OSError, ValueError):
        pass
    motor, modelo, modo = dados.get("motor"), dados.get("modelo"), dados.get("modo")
    return {
        "google_revisao_ia": dados.get("google_revisao_ia") is True,   # revisão opcional (Ollama local) só das falas suspeitas do Google; desligada por padrão
        "motor": motor if motor in MOTORES else MOTOR_PADRAO,
        "modelo": modelo if modelo in MODELOS else MODELO_PADRAO,
        "modo": modo if modo in MODOS else MODO_PADRAO,
        "fundo_texto": dados.get("fundo_texto") is not False,        # fundo atrás do texto traduzido na leitura (ligado quando ausente)
    }


def motor() -> str:
    return ler()["motor"]


def para_execucao(cfg: Dict[str, Any]) -> Dict[str, Any]:
    """Configuração como o executor usa: o Google Tradutor roda sobre o fluxo do motor "web" (o Node só conhece "web"); a marca `google` diz quem traduz."""
    if cfg.get("motor") == "google":
        return {**cfg, "motor": "web", "google": True}
    return dict(cfg)


def salvar(motor_novo: Any = None, modelo: Any = None, modo: Any = None, fundo_texto: Any = None, google_revisao_ia: Any = None) -> Dict[str, Any]:
    """Grava só o que veio e é válido; devolve a configuração resultante."""
    with _trava:
        atual = ler()
        if motor_novo is not None:
            if motor_novo not in MOTORES:
                raise ValueError("Motor de tradução desconhecido.")
            atual["motor"] = motor_novo
        if modelo is not None:
            if modelo not in MODELOS:
                raise ValueError("Modelo desconhecido. Use um dos oferecidos na lista.")
            atual["modelo"] = modelo
        if modo is not None:
            if modo not in MODOS:
                raise ValueError("Modo de tradução desconhecido. Use Normal ou Velocidade.")
            atual["modo"] = modo
        if fundo_texto is not None:
            if not isinstance(fundo_texto, bool):
                raise ValueError("Fundo do texto: use ligado ou desligado.")
            atual["fundo_texto"] = fundo_texto
        if google_revisao_ia is not None:
            if not isinstance(google_revisao_ia, bool):
                raise ValueError("Revisão com IA: use ligado ou desligado.")
            atual["google_revisao_ia"] = google_revisao_ia
        try:
            ARQUIVO.parent.mkdir(parents=True, exist_ok=True)
            temporario = ARQUIVO.with_suffix(".tmp")
            temporario.write_text(json.dumps(atual, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(temporario, ARQUIVO)
        except OSError as erro:
            raise ValueError(f"Não foi possível gravar a configuração: {erro}") from None
        return atual
