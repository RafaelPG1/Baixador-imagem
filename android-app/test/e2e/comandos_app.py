"""Tarefas no app: notebook livre/ocupado/desligado, fila no notebook, fila no celular (envio sem duplicar), cancelamento e obra privada.
O servidor é o ServidorCelular de verdade (rotas, chave, privacidade); só o que o notebook executa (navegador, tradução) é simulado."""
from base import *
from baixador.biblioteca import privado
from baixador.servidor.comandos import GerenteComandos
from baixador.tests.test_comandos import FakeGeral, FakeManual, FakeTraducao
mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "abc123"}).start()
mock.patch("baixador.servidor.comandos.seguranca.validar_url", side_effect=lambda u: u).start()
for n in (1, 2): cap("Obra Pub", n, 'orig')
cap("Obra Pub", 3, 'ok'); cap("Obra Priv", 1, 'orig')
privado.marcar(raiz, "Obra Priv", True)
manual, geral, trad = FakeManual(), FakeGeral(), FakeTraducao()
iniciados = []
def iniciar_auto(d):
    iniciados.append(d); manual.automatico_ativo, manual.estado = True, "procurando"; manual.pagina_info = {"titulo": "Chapter 7", "url": d["url"]}; manual.log.append("Abrindo…"); return None
ger = GerenteComandos(raiz, manual, trad, geral, iniciar_auto, None, passo_s=0.2); s.comandos = ger
def liberar():
    manual.automatico_ativo, manual.estado = False, "fechado"; manual.log.append("Concluído: 2 capítulos salvos.")
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    corpo = lambda: pg.locator("body").inner_text()
    dlg = lambda: pg.locator("dialog.dlg[open]")
    def ir(h):
        pg.evaluate("h => { location.hash = h }", h); pg.wait_for_timeout(400)
    pg.goto("https://app.test/index.html#/tarefas"); aguardar(pg, "Tarefas do notebook")
    aguardar(pg, "Notebook livre.")
    ok("1) aba Tarefas existe e mostra notebook livre", pg.locator('#abas a[data-aba="tarefas"]').count() == 1 and "Notebook livre." in corpo())

    # 2) pedir tradução da obra pelo app; o notebook ocupa a fila e o app mostra obra/capítulo/progresso
    ir("#/online/Obra%20Pub"); aguardar(pg, "Traduzir pendentes")
    pg.get_by_role("button", name="Traduzir pendentes").click(); aguardar(pg, "Pedido enviado ao notebook")
    aguardar(pg, "Em andamento")
    ok("2) tradução pedida: 2 capítulos pendentes (o traduzido fica de fora)", len(trad.adicionadas) == 1 and len(trad.adicionadas[0]) == 2, str(trad.adicionadas))
    trad.itens[0].update(estado="traduzindo", etapa="Detectando balões", feitas=40)
    aguardar(pg, "Notebook ocupado: Traduzindo · Obra Pub"); aguardar(pg, "Detectando balões", 8000)
    ok("2) mostra o que está traduzindo, com progresso", "Detectando balões" in corpo() and pg.locator("progress").count() == 1, corpo()[:200])

    # 3) ocupado: o app diz o que roda e oferece a fila do notebook
    manual.estado = "aguardando"; manual.pagina_info = {"titulo": "Cap 9 aberto", "url": "x"}
    pg.get_by_role("button", name="Buscar capítulos novos").click()
    dlg().wait_for(timeout=8000)
    t = dlg().inner_text()
    ok("3) notebook ocupado: diz a tarefa em andamento", "Notebook ocupado" in t and "Usando o navegador" in t and "Cap 9 aberto" in t, t[:200])
    dlg().get_by_role("button", name="Colocar na fila").click(); aguardar(pg, "Pedido na fila do notebook")
    aguardar(pg, "Na fila do notebook")
    ok("3) entrou na fila do notebook sem começar", geral.chamadas == [], str(geral.chamadas))
    manual.estado = "fechado"                                                           # navegador livre: o notebook começa sozinho
    aguardar(pg, "Buscar capítulos novos (todas as obras)", 8000)
    pg.wait_for_function("() => document.body.innerText.includes('Em andamento')", timeout=8000)
    pg.wait_for_function("() => /Buscando capítulos novos/.test(document.body.innerText)", timeout=8000)
    ok("3) fila começou ao liberar", len(geral.chamadas) == 1)
    # 4) cancelar a busca em andamento: o notebook cancela de verdade e libera
    pg.get_by_role("button", name=re.compile("Cancelar Buscar capítulos novos")).click()
    dlg().get_by_role("button", name="Cancelar tarefa").click(); pg.wait_for_timeout(600)
    ok("4) cancelar chamou o cancelamento real da busca", geral.cancelou == 1)
    pg.wait_for_function("() => document.body.innerText.includes('Cancelando')", timeout=5000)
    geral.ativo = False
    aguardar(pg, "Cancelado")
    ok("4) recurso liberado: o pedido vira Cancelado", "Cancelado" in corpo())

    # 5) notebook desligado: guarda no celular, não duplica ao voltar
    trad.terminar("pronto"); liberar()
    estado["sem_rede"] = True
    pg.get_by_role("button", name="Adicionar obra").click(); pg.wait_for_selector(".folha")
    campos = pg.locator(".folha input"); campos.nth(0).fill("Obra Nova"); campos.nth(1).fill("https://site.com/obra-nova/chapter-1"); campos.nth(2).fill("3")
    pg.get_by_role("button", name="Enviar ao notebook").click(); dlg().wait_for(timeout=8000)
    ok("5) notebook fora do ar: oferece guardar no celular", "Guardar na fila do celular" in dlg().inner_text())
    dlg().get_by_role("button", name="Guardar").click(); aguardar(pg, "Aguardando o notebook")
    n_local = pg.evaluate("JSON.parse(localStorage.getItem('cmd-fila')||'[]').length")
    ok("5) pedido guardado só no celular", n_local == 1 and not iniciados and len([c for c in ger.estado()["comandos"] if c["tipo"] == "adicionar_obra"]) == 0)
    estado["sem_rede"] = False                                                           # o notebook voltou
    pg.wait_for_function("() => /Obra Nova/.test(document.body.innerText) && !/Aguardando o notebook/.test(document.body.innerText)", timeout=20000)
    pg.wait_for_timeout(3500)                                                            # mais ciclos de envio: nada pode duplicar
    adds = [c for c in ger.estado()["comandos"] if c["tipo"] == "adicionar_obra"]
    ok("5) ao reconectar foi enviado uma única vez e executou", len(adds) == 1 and len(iniciados) == 1 and iniciados[0]["limite"] == 3, str((len(adds), len(iniciados))))
    ok("5) o notebook recebeu o id do celular (reenvio seguro)", adds and adds[0]["id"] == json.loads(pg.evaluate("localStorage.getItem('cmd-fila')"))[0]["id"])

    # 6) cancelar pedido que ainda está só no celular: nada chega ao notebook
    pg.get_by_role("button", name=re.compile("Cancelar Adicionar a obra")).click(); dlg().wait_for(timeout=5000)
    dlg().get_by_role("button", name="Cancelar tarefa").click()
    pg.wait_for_function("() => document.body.innerText.includes('Cancelando') || document.body.innerText.includes('Cancelado')", timeout=6000)
    ok("6) download cancelado fecha o navegador (mesmo 'fechar' da tela)", manual.fechou == 1)
    liberar(); aguardar(pg, "Cancelado")
    estado["sem_rede"] = True; pg.get_by_role("button", name="Buscar capítulos novos").click(); dlg().wait_for(timeout=8000); dlg().get_by_role("button", name="Guardar").click(); aguardar(pg, "Aguardando o notebook")
    pg.get_by_role("button", name=re.compile("Cancelar Buscar capítulos novos")).click(); pg.wait_for_timeout(600)
    ok("6) pedido local cancelado some da fila do celular", pg.evaluate("JSON.parse(localStorage.getItem('cmd-fila')||'[]').filter(c => c.tipo === 'buscar_novos').length") == 0)
    estado["sem_rede"] = False; pg.wait_for_timeout(3500)
    ok("6) e nunca chegou ao notebook", len(geral.chamadas) == 1, str(geral.chamadas))

    # 7) privacidade: comando privado não aparece (nem o nome) sem a área privada aberta
    st, r = ger.enviar({"id": "privado-0001-xxxx", "tipo": "traduzir", "params": {"obra": "Obra Priv"}}, True)
    pg.reload(); aguardar(pg, "Tarefas do notebook"); pg.wait_for_timeout(2800)
    t = corpo()
    ok("7) obra privada não aparece com a área fechada (nem a tarefa em andamento pelo nome)", "Obra Priv" not in t and "Notebook ocupado: Traduzindo · Obra privada" in t, t[:300])
    ok("7) mesmo assim o notebook aparece ocupado", "Notebook ocupado" in t)
    # sem a chave, nada
    r = urllib.request.Request(BASE + "/api/app/comandos", headers={"Authorization": "Bearer errada"})
    try: urllib.request.urlopen(r); cod = 200
    except urllib.error.HTTPError as e: cod = e.code
    ok("7) rota exige a chave", cod in (401, 403), str(cod))
    erros = [e for e in erros if "Access is denied" not in e]
    ok("sem erros de JS", not erros, str(erros))
    b.close()
fim()
