"""Orquestra as três etapas sobre as falas de UM capítulo. Nunca levanta erro por causa da qualidade: o pior caso é o texto do Google intacto."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from baixador.traducao.qualidade import correcoes, detector as det_mod, obra as obra_mod, revisao_ia
from baixador.traducao.qualidade.modelos import Alteracao, Fala, Sinal


@dataclass
class Relatorio:
    alteracoes: List[Alteracao] = field(default_factory=list)
    sinais: Dict[str, List[Sinal]] = field(default_factory=dict)
    revisao: Optional[revisao_ia.RelatorioRevisao] = None
    avisos: List[str] = field(default_factory=list)

    def para_json(self) -> Dict[str, Any]:
        r: Dict[str, Any] = {
            "alteracoes": [{"id": a.id, "regra": a.regra, "trecho": a.trecho, "motivo": a.motivo, "antes": a.antes, "depois": a.depois} for a in self.alteracoes],
            "sinais": {i: [{"codigo": s.codigo, "tipo": s.tipo, "severidade": s.severidade, "motivo": s.motivo, "trecho": s.trecho} for s in l] for i, l in self.sinais.items()},
            "resumo": det_mod.resumo(self.sinais), "avisos": self.avisos,
        }
        if self.revisao is not None:
            v = self.revisao
            r["revisao_ia"] = {"disponivel": v.disponivel, "motivo_indisponivel": v.motivo_indisponivel, "modelo": v.modelo, "selecionadas": v.selecionadas, "aceitas": v.aceitas,
                               "sem_mudanca": v.sem_mudanca, "rejeitadas": v.rejeitadas, "falhas": v.falhas, "interrompida": v.interrompida,
                               "decisoes": [{"id": d.id, "status": d.status, "motivo": d.motivo, "antes": d.antes, "depois": d.depois} for d in v.decisoes]}
        return r

    def falas_para_revisar(self) -> Dict[str, List[str]]:
        """Falas que continuam com sinal de severidade alta ou média depois de tudo: {id: [motivos]}."""
        return {i: [s.texto() for s in l if s.severidade in ("alta", "media")] for i, l in self.sinais.items() if any(s.severidade in ("alta", "media") for s in l)}


def processar(falas: List[Fala], pasta_obra: Path, idioma: str = "en", revisar_ia: bool = False, cliente: Optional[revisao_ia.ClienteOllama] = None,
              progresso: Callable[[str], None] = lambda _m: None, cancelado: Callable[[], bool] = lambda: False, usar_dicionario: bool = True) -> Relatorio:
    """Corrige, detecta e (se pedido) revisa. Altera só `fala.traducao`; ids, ordem e quantidade não mudam."""
    rel = Relatorio()
    ids = [f.id for f in falas]
    try:
        obra = obra_mod.carregar(pasta_obra)
        rel.alteracoes = correcoes.corrigir(falas, obra)
        det = det_mod.Detector(obra, usar_dicionario=usar_dicionario, idioma=idioma)
        rel.sinais = det.analisar_falas(falas)
        if revisar_ia and cliente is not None and rel.sinais and not cancelado():
            rel.revisao = revisao_ia.revisar(falas, rel.sinais, det, obra, cliente, idioma, progresso=progresso, cancelado=cancelado)
            if rel.revisao.aceitas:
                rel.sinais = det.analisar_falas(falas)               # o que sobrou depois da revisão
            if not rel.revisao.disponivel:
                rel.avisos.append("Revisão com IA pulada: " + rel.revisao.motivo_indisponivel)
    except Exception as erro:                                          # qualidade é auxiliar: nunca derruba a tradução
        rel.avisos.append(f"Etapa de qualidade falhou ({type(erro).__name__}); o texto do Google seguiu sem ela.")
    finally:
        det_mod.liberar_dicionarios()
    assert [f.id for f in falas] == ids
    return rel
