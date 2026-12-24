"""Nome estável para o acesso do celular na rede local (mDNS / Bonjour): `http://baixador.local:8765/`.

O IP do notebook muda (DHCP, outro Wi-Fi) e a porta aleatória mudava a cada conflito; o nome não. O celular guarda o cookie da chave por
nome, então depois do primeiro QR ele abre direto, sem escanear de novo. Anuncia também um serviço `_http._tcp` ("Baixador Leitura").
Depende do pacote opcional `zeroconf`: sem ele (ou se a rede bloquear multicast) o programa segue com o endereço por IP.
"""
from __future__ import annotations

import socket
import threading
from typing import Any, Optional

NOME_BASE = "baixador"


class Anunciador:
    def __init__(self) -> None:
        self._zc: Any = None
        self._info: Any = None
        self.ip: str = ""
        self.nome: str = ""            # ex.: "baixador.local" (vazio = não está anunciando)
        self.erro: str = ""
        self._trava = threading.RLock()   # iniciar() (em segundo plano) e parar() não se cruzam

    def iniciar(self, ip: str, porta: int, nome_base: str = NOME_BASE) -> str:
        """Anuncia `<nome>.local` -> ip:porta. Devolve o nome anunciado, ou "" (com o motivo em `self.erro`)."""
        with self._trava:
            return self._iniciar(ip, porta, nome_base)

    def _iniciar(self, ip: str, porta: int, nome_base: str) -> str:
        self.parar()
        self.erro = ""
        try:
            from zeroconf import IPVersion, NonUniqueNameException, ServiceInfo, Zeroconf
        except ImportError:
            self.erro = "Para o endereço com nome (baixador.local), instale o pacote zeroconf: pip install zeroconf"
            return ""
        try:
            zc = Zeroconf(ip_version=IPVersion.V4Only, interfaces=[ip])        # só a interface da rede local, nunca todas
        except Exception as e:
            self.erro = f"Não consegui anunciar o nome na rede ({e})."
            return ""
        for n in range(1, 4):                                                  # outro notebook já usa "baixador"? tenta baixador-2, -3
            nome = nome_base if n == 1 else f"{nome_base}-{n}"
            info = ServiceInfo("_http._tcp.local.", f"Baixador Leitura {nome}._http._tcp.local.", addresses=[socket.inet_aton(ip)],
                               port=porta, server=f"{nome}.local.", properties={"path": "/"})
            try:
                zc.register_service(info, ttl=120)
            except NonUniqueNameException:
                continue
            except Exception as e:
                self.erro = f"Não consegui anunciar o nome na rede ({e})."
                break
            self._zc, self._info, self.ip, self.nome = zc, info, ip, f"{nome}.local"
            return self.nome
        try:
            zc.close()
        except Exception:
            pass
        self.erro = self.erro or "Os nomes baixador.local, baixador-2.local e baixador-3.local já estão em uso na rede."
        return ""

    def parar(self) -> None:
        with self._trava:
            self._parar()

    def _parar(self) -> None:
        zc, info, self._zc, self._info, self.nome, self.ip = self._zc, self._info, None, None, "", ""
        if zc is None:
            return
        try:
            zc.unregister_service(info)
        except Exception:
            pass
        try:
            zc.close()
        except Exception:
            pass
