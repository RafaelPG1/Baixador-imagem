"""Copia o leitor da web (web/leitor) para o app, para os dois lerem do MESMO jeito (botões, atalhos, barra de progresso).

Roda antes de `npx cap sync android` (o fluxo do GitHub já faz isso). Gera em www/: leitor.html, layout.js, leitor.js, leitor.css e as fontes .woff2. A verificação (verificacao.js/css) NÃO vai: o app só tem a leitura do usuário.
Esses arquivos são cópias: não edite aqui, edite em web/leitor/ (ficam fora do Git, ver .gitignore).
O que é específico do app (ler online com a chave, ler as obras baixadas, links) fica em www/leitor-app.js, que entra
ANTES do leitor.js, e em www/tela.js (tradução do trecho visível), que entra DEPOIS.
"""
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent.parent
ORIGEM = RAIZ / "web" / "leitor"
DESTINO = Path(__file__).resolve().parent.parent / "www"


def trocar(texto: str, antigo: str, novo: str) -> str:
    if texto.count(antigo) != 1:
        sys.exit(f"ERRO: o leitor da web mudou; não achei (ou achei mais de um) trecho esperado: {antigo!r}")
    return texto.replace(antigo, novo)


def main() -> None:
    html = (ORIGEM / "leitor.html").read_text(encoding="utf-8")
    html = trocar(html, 'href="/estatico/leitor.css"', 'href="leitor.css"')
    html = trocar(html, '<script src="/estatico/layout.js"></script>', '<script src="layout.js"></script>')
    html = trocar(html, '<script src="/estatico/sincronia.js"></script>', '<script src="sincronia.js"></script>')
    html = trocar(html, '<script src="/estatico/leitor.js"></script>', '<script src="diag-scroll.js"></script>\n<script src="armazenamento.js"></script>\n<script src="leitor-app.js"></script>\n<script src="leitor.js"></script>\n<script src="tela.js"></script>')
    (DESTINO / "leitor.html").write_text(html, encoding="utf-8")
    # O leitor nativo desenha as falas com o MESMO código: o trecho de desenho do leitor.js vira um módulo à parte.
    js = (ORIGEM / "leitor.js").read_text(encoding="utf-8")
    ini, fim = "  var NS = 'http://www.w3.org/2000/svg';", "  // O encaixe é da IMAGEM inteira"
    if js.count(ini) != 1 or js.count(fim) != 1:
        sys.exit("ERRO: o leitor da web mudou; não achei o trecho de desenho das falas (leitor.js).")
    (DESTINO / "desenho.js").write_text("/* Gerado por scripts/copiar_leitor.py a partir de web/leitor/leitor.js: não edite. */\n(function () {\n  'use strict';\n" + js[js.index(ini):js.index(fim)] +
                                        "  window.Desenho = { elSvg: elSvg, medidorDa: medidorDa, textoDaFala: textoDaFala, escrever: escrever, estiloDa: estiloDa };\n})();\n", encoding="utf-8")
    for nome in ("layout.js", "leitor.js", "leitor.css"):
        (DESTINO / nome).write_text((ORIGEM / nome).read_text(encoding="utf-8"), encoding="utf-8")
    (DESTINO / "sincronia.js").write_text((RAIZ / "web" / "compartilhado" / "sincronia.js").read_text(encoding="utf-8"), encoding="utf-8")   # histórico/sincronia: o app.js e o celular usam o mesmo
    (DESTINO / "dialogo.js").write_text((RAIZ / "web" / "compartilhado" / "dialogo.js").read_text(encoding="utf-8"), encoding="utf-8")   # janelas (confirmar/avisar/perguntar)
    for fonte in (RAIZ / "web" / "compartilhado" / "fontes").glob("*.woff2"):
        (DESTINO / fonte.name).write_bytes(fonte.read_bytes())
    print("Leitor da web copiado para o app: leitor.html, layout.js, leitor.js, leitor.css, sincronia.js e a fonte.")


if __name__ == "__main__":
    main()
