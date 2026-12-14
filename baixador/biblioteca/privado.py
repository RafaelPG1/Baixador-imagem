"""Obras privadas: somem da interface até a senha (`SENHA_PRIVADO` no `.env`) abrir o modo privado.

A marca é o arquivo `.privado` dentro da pasta da obra (acompanha renomear/mover). O estado "aberto" vale para o notebook e expira
sozinho; o celular abre a sua própria sessão (token por aparelho) e o notebook aberto não abre o celular. Isto é ocultação na interface, não criptografia: os arquivos seguem no disco.
"""

from __future__ import annotations

import hmac
import os
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, Iterable, Optional, Set, Tuple

from baixador.biblioteca import organizacao as org
from baixador.nucleo import ambiente

MARCA = ".privado"
MINUTOS = 30                       # o modo privado fecha sozinho depois disto
TENTATIVAS, BLOQUEIO = 5, 60.0     # 5 senhas erradas → 60 s sem aceitar nenhuma

_trava = threading.Lock()
_estado: Dict[str, float] = {"ate": 0.0, "bloqueado_ate": 0.0, "erros": 0.0}
_cache: Dict[str, Any] = {"raiz": None, "quando": 0.0, "valor": (frozenset(), frozenset())}
_chaves_das_marcas = ("rel", "obra", "nome", "c", "p", "pasta", "conjunto")


def _senha() -> str:
    return ambiente.ler_env().get("SENHA_PRIVADO", "")


def configurado() -> bool:
    return bool(_senha())


def aberto() -> bool:
    return time.monotonic() < _estado["ate"]


def restante() -> int:
    return max(0, int(_estado["ate"] - time.monotonic()))


def abrir(senha: str, _sessao: bool = True) -> Tuple[bool, str]:
    """(ok, motivo). Compara em tempo constante e limita tentativas."""
    esperada = _senha()
    if not esperada:
        return False, "Defina SENHA_PRIVADO no arquivo .env e reinicie o notebook."
    with _trava:
        agora = time.monotonic()
        if agora < _estado["bloqueado_ate"]:
            return False, "Muitas tentativas. Aguarde um minuto."
        if hmac.compare_digest(senha.encode("utf-8"), esperada.encode("utf-8")):
            _estado.update(erros=0.0)
            if _sessao:
                _estado["ate"] = agora + MINUTOS * 60
            return True, ""
        _estado["erros"] += 1
        if _estado["erros"] >= TENTATIVAS:
            _estado.update(bloqueado_ate=agora + BLOQUEIO, erros=0.0)
        return False, "Senha incorreta."


def fechar() -> None:
    _estado["ate"] = 0.0


def estender() -> None:
    """Renova os 30 min só se o modo já está aberto (chamado por ação do usuário, nunca pela consulta periódica)."""
    with _trava:
        if aberto():
            _estado["ate"] = time.monotonic() + MINUTOS * 60


def _liberado(liberado: Optional[bool]) -> bool:
    """None = vale o modo aberto do notebook; True/False = decisão de quem chama (o celular passa o resultado do seu token)."""
    return aberto() if liberado is None else liberado


_tokens: Dict[str, float] = {}     # sessões do celular: cada aparelho abre com a senha e recebe o seu token (não abre o notebook)


def abrir_celular(senha: str) -> Tuple[Optional[str], str]:
    """(token, motivo). Mesma senha e mesmo limite de tentativas do notebook."""
    ok, motivo = abrir(senha, _sessao=False)
    if not ok:
        return None, motivo
    agora = time.monotonic()
    with _trava:
        for t in [t for t, ate in _tokens.items() if ate <= agora]:
            del _tokens[t]
        if len(_tokens) >= 20:
            _tokens.pop(min(_tokens, key=_tokens.get))
        token = secrets.token_urlsafe(24)
        _tokens[token] = agora + MINUTOS * 60
    return token, ""


def token_valido(token: str) -> bool:
    ate = _tokens.get(token or "")
    return bool(ate) and time.monotonic() < ate


def restante_token(token: str) -> int:
    return max(0, int(_tokens.get(token or "", 0) - time.monotonic()))


def fechar_celular(token: str) -> None:
    _tokens.pop(token or "", None)


def pastas(raiz: Path) -> Set[str]:
    """Pastas (nomes) das obras marcadas como privadas. Reavalia a cada segundo no máximo."""
    raiz = Path(raiz)
    with _trava:
        if _cache["raiz"] == str(raiz) and time.monotonic() - _cache["quando"] < 1.0:
            return set(_cache["valor"][0])
    try:
        achadas = frozenset(e.name for e in os.scandir(raiz) if e.is_dir(follow_symlinks=False) and os.path.exists(os.path.join(e.path, MARCA)))
    except OSError:
        achadas = frozenset()
    with _trava:
        _cache.update(raiz=str(raiz), quando=time.monotonic(), valor=(achadas, frozenset(org._chave(n) for n in achadas)))
    return set(achadas)


def marcar(raiz: Path, pasta: str, privado: bool) -> bool:
    """Liga/desliga a marca. False se a pasta não existir dentro da raiz."""
    alvo = Path(raiz) / pasta
    if not pasta or pasta != Path(pasta).name or pasta.startswith(".") or not alvo.is_dir() or alvo.is_symlink():
        return False
    marca = alvo / MARCA
    if privado:
        marca.write_text("", encoding="utf-8")
    elif marca.exists():
        marca.unlink()
    _cache["quando"] = 0.0
    return True


def _oculto(raiz: Path, texto: str, liberado: Optional[bool]) -> bool:
    if _liberado(liberado):
        return False
    ocultas = pastas(raiz)
    if not ocultas or not isinstance(texto, str) or not texto:
        return False
    primeiro = texto.replace("\\", "/").strip("/").split("/", 1)[0]
    return primeiro in ocultas or (bool(org._chave(primeiro)) and org._chave(primeiro) in _cache["valor"][1])


def menciona(raiz: Path, valores: Iterable[Any], liberado: Optional[bool] = None) -> bool:
    """True se algum texto aponta para obra privada que está oculta. `liberado=False`: oculta mesmo com o modo aberto (celular)."""
    return any(_oculto(raiz, v, liberado) for v in valores if isinstance(v, str))


def pedido_oculto(raiz: Path, campos: Dict[str, Any], liberado: Optional[bool] = None) -> bool:
    """Confere só os campos que carregam obra/capítulo (consulta ou corpo JSON); listas de textos também."""
    for k in _chaves_das_marcas + ("rels", "capitulos"):
        v = campos.get(k)
        if isinstance(v, (list, tuple)):
            if menciona(raiz, v, liberado):
                return True
        elif menciona(raiz, [v], liberado):
            return True
    return False


def limpar(raiz: Path, obj: Any, liberado: Optional[bool] = None) -> Any:
    """Tira de qualquer resposta JSON os itens (e chaves) que citam obra privada oculta."""
    if _liberado(liberado) or not pastas(raiz):
        return obj
    if isinstance(obj, list):
        return [limpar(raiz, i, liberado) for i in obj if not _item_oculto(raiz, i, liberado)]
    if isinstance(obj, dict):
        return {k: limpar(raiz, v, liberado) for k, v in obj.items() if not (isinstance(k, str) and menciona(raiz, [k], liberado) and k not in ("obra", "nome", "rel", "p", "c"))}
    return obj


def _item_oculto(raiz: Path, item: Any, liberado: Optional[bool]) -> bool:
    if isinstance(item, str):
        return menciona(raiz, [item], liberado)
    if isinstance(item, dict):
        return menciona(raiz, [item.get(k) for k in _chaves_das_marcas], liberado)
    return False
