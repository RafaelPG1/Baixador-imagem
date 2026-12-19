"""Qualidade da tradução automática (Google Tradutor): correções seguras, detector de falas suspeitas e revisão opcional com IA local.

Três etapas, sempre sobre `Fala` (id, original, tradução), nunca sobre o arquivo do capítulo:
  1. `correcoes`: troca só o que o ORIGINAL confirma (nomes, termos fixos, tratamentos) e registra cada alteração;
  2. `detector`: só SINALIZA (nunca altera o texto) e diz o motivo;
  3. `revisao_ia`: opcional; manda ao TranslateGemma local SÓ as falas de sinal alto e só aceita a resposta se ela passar numa validação rígida.
Os dados editáveis de cada obra ficam em `<obra>/qualidade.json` (veja `LEIA-ME.txt` desta pasta).
"""
