// Lançamento por mensagem de texto (ex: "mercado 150 pix", "tênis 600 3x")
// O interpretador fica em supabase/functions/_shared/parser-mensagem.js (compartilhado com o bot de WhatsApp).

function _mapaCategorias() {
  const mapa = {};
  for (const c of CATEGORIAS) mapa[c] = SUBCATEGORIAS[c] || [];
  return mapa;
}

function abrirLancamentoPorMensagem(textoInicial = '') {
  abrirBottomSheet(`
    <h2 style="margin-bottom:var(--esp-sm);font-size:var(--tam-lg)">⚡ Lançar por mensagem</h2>
    <p class="texto-secundario" style="font-size:var(--tam-sm);margin-bottom:var(--esp-sm)">
      Escreva como se mandasse um WhatsApp. Uma despesa por linha.
    </p>
    <div class="form-grupo">
      <textarea id="msg-texto" rows="5" placeholder="mercado 150&#10;uber 32,50 pix&#10;tênis 600 em 3x&#10;ontem padaria 18,90&#10;jantar 230 #lazer/bares">${_escHtml(textoInicial)}</textarea>
    </div>
    <details class="importacao-ajuda">
      <summary>Como escrever</summary>
      <ul>
        <li><strong>Valor:</strong> 150 · 32,50 · 1.234,56 · R$ 80</li>
        <li><strong>Parcelas:</strong> 3x · em 10x · 6 vezes (valor = total da compra)</li>
        <li><strong>Meio:</strong> pix · débito · dinheiro · cartão (padrão: cartão)</li>
        <li><strong>Data:</strong> ontem · anteontem · 12/11 · dia 5 (padrão: hoje)</li>
        <li><strong>Categoria:</strong> #lazer ou #lazer/bares (senão, o app sugere pelo histórico)</li>
        <li><strong>Receita:</strong> comece com + ou use "recebi" (ex: recebi freela 2000)</li>
      </ul>
    </details>
    <div id="msg-erros"></div>
    <button class="btn btn--primario" id="msg-interpretar" style="margin-top:var(--esp-sm)">Revisar e lançar</button>
  `);

  const txt = document.getElementById('msg-texto');
  txt.focus();
  document.getElementById('msg-interpretar').onclick = async () => {
    const resultados = ParserMensagem.interpretarVariasLinhas(txt.value, {
      hoje: hojeLocalISO(),
      categorias: _mapaCategorias(),
    });
    const erros = resultados.filter((r) => !r.ok);
    const validos = resultados.filter((r) => r.ok);

    if (erros.length) {
      document.getElementById('msg-erros').innerHTML = `<div class="erro" style="font-size:var(--tam-sm)">
        ${erros.map((e) => `“${_escHtml(e.linha)}”: ${_escHtml(e.erro)}`).join('<br>')}</div>`;
      if (!validos.length) return;
    }

    const itens = validos.map((r) => ({
      descricao: r.descricao,
      valorAbs: r.valor,
      receita: r.receita,
      data_evento: r.data_evento,
      meio: r.meio,
      parcelas: r.parcelas,
      categoria: r.categoria,
      subcategoria: r.subcategoria,
    }));
    await _enriquecerItens(itens);
    // Na digitação manual, só desmarca por duplicata se o usuário não tiver certeza — mantém marcado e avisa
    for (const it of itens) if (it.aviso.startsWith('Possível duplicata')) it.incluir = true;
    abrirRevisaoLote(itens, {
      titulo: 'Confirmar lançamentos',
      nota: erros.length ? `${erros.length} linha(s) ignorada(s) por erro.` : '',
    });
  };
}

// Abre o fluxo quando o app recebe texto compartilhado (PWA share target — ex: compartilhar uma mensagem do WhatsApp)
function verificarTextoCompartilhado() {
  const params = new URLSearchParams(location.search);
  const texto = [params.get('texto'), params.get('titulo')].filter(Boolean).join('\n');
  if (!texto) return;
  history.replaceState(null, '', location.pathname);
  abrirLancamentoPorMensagem(texto);
}
