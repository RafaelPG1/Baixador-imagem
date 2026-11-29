"""Gravação que sobrevive a queda de energia: escreve num temporário, força para o disco (fsync) e só então troca o arquivo.
Ou o arquivo antigo fica inteiro, ou o novo; nunca um meio-termo truncado."""
from __future__ import annotations

import os
from pathlib import Path


def gravar_texto(arquivo: Path, texto: str) -> None:
    arquivo = Path(arquivo)
    arquivo.parent.mkdir(parents=True, exist_ok=True)
    tmp = arquivo.with_name(arquivo.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(texto)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, arquivo)
