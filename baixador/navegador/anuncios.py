"""Sobreposições de anúncio que cobrem a tela e engolem o clique no "próximo" (Comix e similares).

Sem isso o programa ficava parado até a pessoa clicar na tela: o clique "consumia" a sobreposição, abria o anúncio em outra aba, o programa fechava a aba e
só então seguia. Aqui a própria página é limpa: o elemento é escondido (nunca clicado, então o anúncio nem chega a abrir). Só vale o que PARECE anúncio e
cobre a tela; o conteúdo do capítulo (imagens grandes, blocos de página, o botão "próximo" e o que o contém) nunca é tocado.
"""

from __future__ import annotations

from typing import Any, List

# Devolve a lista de sobreposições escondidas: [{alvo: "div#id.classe", como: "fechar"|"esconder"}]. Idempotente e barata (uns 5 elementFromPoint).
JS_DESBLOQUEAR = r"""
() => {
  const vw = innerWidth, vh = innerHeight, area = vw * vh, feitos = [];
  if (!vw || !vh) return feitos;
  const rotulo = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  const prox = document.querySelector('[data-baixador-prox]');
  // conteúdo legítimo: o leitor (blocos de página, várias imagens grandes), o botão "próximo" e quem o contém
  const imagensGrandes = (c) => [...c.querySelectorAll('img')].filter(i => (i.naturalWidth || i.width) >= 200 && (i.naturalHeight || i.height) >= 150).length;
  const conteudo = (c) => c === document.body || c === document.documentElement || c.querySelector('[data-baixador-pag],[data-baixador-prox]') || (prox && (c.contains(prox) || prox.contains(c)))
    || imagensGrandes(c) >= 3 || c.matches('main,article,[role=main]') || c.querySelectorAll('p').length > 6;
  const pontos = [[.5, .5], [.25, .3], [.75, .3], [.25, .75], [.75, .75], [.5, .12], [.5, .88]].map(([x, y]) => [vw * x, vh * y]);
  if (prox) { const r = prox.getBoundingClientRect(); if (r.width && r.height) pontos.unshift([r.left + r.width / 2, r.top + r.height / 2]); }
  const feito = new Set();
  for (const [x, y] of pontos) {
    let e = document.elementFromPoint(x, y);
    if (!e) continue;
    if (prox && (e === prox || prox.contains(e))) continue;                       // o ponto cai no próprio botão: nada o cobre
    // sobe até o contêiner que cobre a tela (fixo/absoluto, grande, por cima)
    let alvo = null;
    for (let c = e; c && c !== document.body && c !== document.documentElement; c = c.parentElement) {
      const st = getComputedStyle(c);
      if (!['fixed', 'absolute', 'sticky'].includes(st.position)) continue;
      const r = c.getBoundingClientRect();
      const z = parseInt(st.zIndex, 10);
      const cobre = r.width * r.height >= 0.25 * area || (r.left <= x && x <= r.right && r.top <= y && y <= r.bottom && (z >= 100 || r.width * r.height >= 0.1 * area));
      if (cobre && (z >= 1 || r.width * r.height >= 0.6 * area) && st.display !== 'none' && st.visibility !== 'hidden') alvo = c;
    }
    if (!alvo || feito.has(alvo) || conteudo(alvo)) continue;
    // anúncio de verdade costuma ter: iframe, link de fora, pouca ou nenhuma coisa legível, ou nome com ad/popup/overlay/interstitial/modal
    const nome = ((alvo.id || '') + ' ' + (typeof alvo.className === 'string' ? alvo.className : '')).toLowerCase();
    const suspeito = /(^|[\s_-])(ad|ads|adv|advert|banner|popup|pop-up|popunder|overlay|interstitial|modal|backdrop|sponsor|promo|vignette|lightbox)([\s_-]|$)|adsbygoogle|google_ads|aswift/.test(nome)
      || !!alvo.querySelector('iframe') || (alvo.innerText || '').trim().length < 40 || !(alvo.innerText || '').trim();
    if (!suspeito) continue;
    feito.add(alvo);
    // 1) um botão de fechar do próprio anúncio; 2) esconde (nunca clica no anúncio)
    const fechar = [...alvo.querySelectorAll('button,a,div,span,[role=button]')].find(b => {
      const t = ((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '')).trim();
      const r = b.getBoundingClientRect();
      return r.width > 4 && r.height > 4 && r.width < 160 && !b.querySelector('iframe') && (/^(x|×|✕|✖|close|fechar|skip|pular|dismiss|fechar anúncio|skip ad)$/i.test(t) || /(close|fechar|dismiss)/i.test((b.getAttribute('aria-label') || '') + ' ' + (typeof b.className === 'string' ? b.className : '') + ' ' + (b.id || '')));
    });
    let como = 'esconder';
    if (fechar) { try { fechar.click(); como = 'fechar'; } catch (_) {} }
    const ainda = alvo.isConnected && getComputedStyle(alvo).display !== 'none' && getComputedStyle(alvo).visibility !== 'hidden' && alvo.getBoundingClientRect().width > 0;
    if (ainda) { alvo.style.setProperty('display', 'none', 'important'); alvo.setAttribute('data-baixador-oculto', '1'); como = como === 'fechar' ? 'fechar+esconder' : 'esconder'; }
    document.body.style.setProperty('overflow', getComputedStyle(document.body).overflow === 'hidden' ? 'auto' : getComputedStyle(document.body).overflow);   // anúncios travam a rolagem
    feitos.push({alvo: rotulo(alvo), como});
  }
  return feitos;
}
"""


def desbloquear(pagina: Any, registrar: Any = None) -> List[dict]:
    """Esconde as sobreposições de anúncio da aba. Nunca levanta: se a página estiver navegando, devolve []."""
    try:
        feitos = pagina.evaluate(JS_DESBLOQUEAR) or []
    except Exception:
        return []
    if registrar:
        for f in feitos:
            registrar(f"Sobreposição de anúncio removida ({f['como']}): {f['alvo'][:80]}")
    return feitos
