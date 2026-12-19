"""Estruturas comuns às etapas de qualidade."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import List, Optional


@dataclass
class Fala:
    """Uma fala do capítulo: `id` é o da fala no capítulo (p001-b3), `origem` o texto original, `traducao` o que o Google devolveu (ou None)."""
    id: str
    origem: str
    traducao: Optional[str] = None


@dataclass
class Alteracao:
    id: str
    regra: str
    trecho: str            # "ARTE -> ARTH"
    antes: str
    depois: str
    motivo: str


@dataclass(frozen=True)
class Sinal:
    codigo: str
    tipo: str              # gramatica | expressao | construcao | sentido | nome | ocr | legenda
    severidade: str        # alta | media | baixa
    motivo: str
    trecho: str = ""
    verificavel: bool = False   # True: dá para checar objetivamente se o problema sumiu depois de uma revisão

    def texto(self) -> str:
        t = f" (trecho: {self.trecho})" if self.trecho else ""
        return f"[{self.severidade}] {self.tipo}/{self.codigo}: {self.motivo}{t}"


@dataclass
class Decisao:
    id: str
    status: str            # aceita | sem_mudanca | rejeitada | falha
    motivo: str
    antes: str
    depois: str = ""
    sinais: List[str] = field(default_factory=list)
    segundos: float = 0.0
