from base import *
from collections import Counter
for n in (1, 2, 3, 4): cap("Obra A", n, 'ok')
cap("Obra O", 1, 'orig'); cap("Obra O", 2, 'orig')
def bd_apagar_img(pg, rel):
    pg.evaluate("""(rel) => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction('imgs','readwrite'); const s = t.objectStore('imgs'); const k = s.getAllKeys(IDBKeyRange.bound(rel+'|', rel+'|\\uffff')); k.onsuccess = () => { s.delete(k.result.find(x => !x.includes('limpeza'))); }; t.oncomplete = () => r(); }; })""", rel)
def painel_barra(pg): return pg.locator('#barra-lote').inner_text() if pg.locator('#barra-lote:not([hidden])').count() else ''
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/online/Obra%20A"); aguardar(pg, "Baixar traduzidos (4)")

    # --- 1) trocar de aba não interrompe; barra acompanha; serviço nativo
    atraso(pg, 0.7)
    pg.get_by_text("Baixar traduzidos (4)").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click()
    aguardar(pg, "Baixando"); pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(300)
    ok("barra visível na aba Baixadas", "Baixando" in painel_barra(pg), painel_barra(pg).replace("\n", " | "))
    pg.evaluate("location.hash = '#/ajustes'"); pg.wait_for_timeout(2500)
    t = painel_barra(pg); ok("barra segue atualizando em Ajustes", re.search(r"(\d) de 4", t) is not None, t.replace("\n", " | "))
    ok("serviço nativo ativo durante o lote", pg.evaluate("__log")[0] == 'iniciar' and any(l.startswith('atualizar') for l in pg.evaluate("__log")))
    aguardar(pg, "Concluído", 40000); ok("downloads terminaram sem estar na tela", len(caps_locais(pg)) == 4 and 'finalizar' == pg.evaluate("__log")[-1])
    pg.get_by_role("button", name="Fechar").first.click()

    # --- 2) já baixados: nada entra; mesmo capítulo duas vezes não duplica
    pg.evaluate("location.hash = '#/online/Obra%20A'"); aguardar(pg, "Traduzidos já estão no celular"); n0 = len(reqs)
    ok("botão do lote desativado quando tudo já está no celular", pg.get_by_text("Traduzidos já estão no celular").is_disabled())
    pg.get_by_role("button", name="Selecionar").click(); pg.get_by_role("button", name="Marcar visíveis").click(); pg.get_by_role("button", name=re.compile("Ler offline")).click(); pg.wait_for_timeout(800)
    ok("seleção de capítulos já salvos: zero requisições", len(reqs) == n0, f"{len(reqs)-n0}")
    ok("aviso de que já estão no celular", "já estão no celular" in pg.locator('#toast').inner_text())

    # --- 3) cópia incompleta/inválida baixa de novo (só ela)
    bd_apagar_img(pg, "Obra A/Capitulo 2"); pg.reload(); aguardar(pg, "Obra A"); pg.wait_for_timeout(800)
    atraso(pg, 0.0); n0 = len(reqs)
    pg.get_by_role("button", name=re.compile("Baixar traduzidos \\(1\\)")).click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Concluído", 20000)
    ok("cópia com página faltando: baixa só o capítulo 2", reqs[n0:] == ["Obra A/Capitulo 2"], str(reqs[n0:]))
    pg.get_by_role("button", name="Fechar").first.click()

    # --- 4) mesmo capítulo pedido 2× enquanto na fila: 1 requisição
    limpar = lambda: pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction(['caps','imgs','obras'],'readwrite'); ['caps','imgs','obras'].forEach(n => t.objectStore(n).clear()); t.oncomplete = () => { localStorage.removeItem('lote-job'); r(); }; }; }) """)
    limpar(); reqs.clear(); atraso(pg, 8.0); pg.reload(); aguardar(pg, "Obra A"); pg.wait_for_timeout(500)
    btn = pg.locator('.acao[data-rel="Obra A/Capitulo 3"]'); btn.click(); pg.wait_for_timeout(200)
    ok("botão do capítulo desativa ao entrar na fila", btn.is_disabled())
    btn.click(force=True) if False else None
    pg.get_by_role("button", name="Selecionar").click(); pg.locator('input[type=checkbox]').nth(1).check()  # cap 3 de novo (lista do mais novo: 4,3,2,1)
    pg.get_by_role("button", name=re.compile("Ler offline")).click(); pg.wait_for_timeout(300)
    ok("duplicado na fila: aviso 'Já está na fila'", "na fila" in pg.locator('#toast').inner_text().lower(), pg.locator('#toast').inner_text())

    # --- 5) cap 1 e 2 entram no mesmo lote (soma), pausar / retomar / cancelar pela barra
    atraso(pg, 0.8)
    pg.get_by_role("button", name=re.compile("Concluir")).click() if pg.get_by_role("button", name="Concluir").count() else None
    aguardar(pg, "Baixando"); pg.get_by_role("button", name="Pausar").first.click(); aguardar(pg, "Pausado", 15000)
    n1 = len(reqs); pg.wait_for_timeout(1800); ok("pausar pela barra: para", len(reqs) == n1 and pg.evaluate("__log")[-1] == 'finalizar')
    pg.get_by_role("button", name="Retomar").first.click(); aguardar(pg, "Concluído", 20000); ok("retomar conclui", "Obra A/Capitulo 3|true|true" in caps_locais(pg))
    ok("capítulo 3 baixado 1 vez só", reqs.count("Obra A/Capitulo 3") == 1, str(Counter(reqs)))
    pg.get_by_role("button", name="Fechar").first.click()
    # cancelar
    limpar(); reqs.clear(); pg.reload(); aguardar(pg, "Obra A"); pg.wait_for_timeout(500)
    pg.get_by_role("button", name="Selecionar").click(); pg.get_by_role("button", name="Marcar visíveis").click(); pg.get_by_role("button", name=re.compile("Ler offline")).click()
    aguardar(pg, "Baixando"); pg.get_by_role("button", name="Cancelar").first.click(); aguardar(pg, "Cancelado", 15000)
    n2 = len(reqs); pg.wait_for_timeout(2500); ok("cancelar pela barra: para e não baixa o resto", len(reqs) == n2 and n2 < 4, f"{n2}")
    pg.get_by_role("button", name="Fechar").first.click()

    # --- 6) original-only baixado à mão não repete
    limpar(); reqs.clear(); atraso(pg, 0); pg.goto("https://app.test/index.html#/online/Obra%20O"); aguardar(pg, "Nenhum capítulo traduzido")
    pg.get_by_role("button", name="Selecionar").click(); pg.get_by_role("button", name="Marcar visíveis").click(); pg.get_by_role("button", name=re.compile("Ler offline")).click(); aguardar(pg, "Concluído", 20000)
    pg.get_by_role("button", name="Fechar").first.click(); n0 = len(reqs)
    pg.get_by_role("button", name="Selecionar").click() if pg.get_by_role("button", name="Selecionar").count() else None
    pg.get_by_role("button", name="Marcar visíveis").click(); pg.get_by_role("button", name=re.compile("Ler offline")).click(); pg.wait_for_timeout(700)
    ok("original baixado à mão: segunda vez não baixa", len(reqs) == n0 and len(caps_locais(pg)) == 2, f"{len(reqs)-n0}")
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
