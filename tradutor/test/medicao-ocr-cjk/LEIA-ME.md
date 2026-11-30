Mede o OCR de japonês/coreano com o `tesseract` instalado no sistema (idiomas jpn, jpn_vert e kor) e as funções de `src/ocr/cjk.js`.
Rode dentro desta pasta, nesta ordem: `python3 gerar.py` (cria imagens com as fontes Noto CJK), `python3 medir.py`, `node avaliar.mjs`, `python3 relatorio.py`.
Precisa de Pillow e das fontes Noto CJK em /usr/share/fonts/opentype/noto (ajuste `F` em gerar.py). São imagens sintéticas, não páginas reais de mangá.
