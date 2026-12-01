// Importação de arquivos (CSV / OFX) e tela de revisão em lote
// A tela de revisão (abrirRevisaoLote) também é usada pelo lançamento por mensagem (js/mensagem.js).

function _escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hojeLocalISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ===== PARSE DE VALORES E DATAS =====

function _parseValorBR(txt) {
  if (txt == null) return null;
  let s = String(txt).trim().replace(/r\$\s*/i, '').replace(/\s/g, '');
  if (!s) return null;
  let negativo = false;
  if (/^\(.*\)$/.test(s)) { negativo = true; s = s.slice(1, -1); }   // (123,45) contábil
  if (s.endsWith('-')) { negativo = true; s = s.slice(0, -1); }        // 123,45-
  if (s.startsWith('-')) { negativo = !negativo; s = s.slice(1); }
  if (s.startsWith('+')) s = s.slice(1);
  const temVirgula = s.includes(','), temPonto = s.includes('.');
  if (temVirgula && temPonto) {
    // O separador que aparece por último é o decimal
    s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (temVirgula) {
    s = s.replace(',', '.');
  } else if (temPonto && /^\d{1,3}(\.\d{3})+$/.test(s)) {
    s = s.replace(/\./g, ''); // 1.234 → milhar
  }
  const n = parseFloat(s);
  if (!isFinite(n)) return null;
  return negativo ? -n : n;
}

function _parseDataBR(txt) {
  const s = String(txt || '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/))) {
    const ano = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${ano}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`; // OFX
  return null;
}

// ===== CSV =====

function _detectarDelimitador(linha) {
  const cands = [';', ',', '\t', '|'];
  return cands.map((d) => [d, linha.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
}

// Parser CSV com suporte a aspas
function _parseCSV(texto) {
  const linhas = texto.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const delim = _detectarDelimitador(linhas[0]);
  return linhas.map((linha) => {
    const campos = [];
    let atual = '', emAspas = false;
    for (let i = 0; i < linha.length; i++) {
      const c = linha[i];
      if (c === '"') {
        if (emAspas && linha[i + 1] === '"') { atual += '"'; i++; }
        else emAspas = !emAspas;
      } else if (c === delim && !emAspas) {
        campos.push(atual.trim()); atual = '';
      } else atual += c;
    }
    campos.push(atual.trim());
    return campos;
  });
}

const _COLUNAS = {
  data:         ['data', 'date', 'dt', 'data lancamento', 'data da compra', 'data compra'],
  descricao:    ['descricao', 'title', 'historico', 'lancamento', 'estabelecimento', 'memo', 'detalhe', 'descricao do lancamento', 'nome'],
  valor:        ['valor', 'amount', 'value', 'valor r$', 'valor (r$)', 'quantia'],
  categoria:    ['categoria', 'category'],
  subcategoria: ['subcategoria', 'subcategory'],
  meio:         ['meio', 'meio de pagamento', 'forma de pagamento'],
  parcelas:     ['parcelas', 'parcelado', 'n parcelas'],
};

function _mapearColunas(cabecalho) {
  const norm = cabecalho.map((c) => ParserMensagem.normalizar(c).replace(/[^a-z0-9 $()]/g, '').trim());
  const mapa = {};
  for (const [campo, nomes] of Object.entries(_COLUNAS)) {
    let idx = norm.findIndex((c) => nomes.includes(c));
    if (idx < 0) idx = norm.findIndex((c) => nomes.some((n) => c.startsWith(n)));
    if (idx >= 0 && !Object.values(mapa).includes(idx)) mapa[campo] = idx;
  }
  return mapa;
}

function _resolverCategoriaTexto(cat, sub) {
  if (!cat) return { categoria: null, subcategoria: null };
  const n = ParserMensagem.normalizar;
  const categoria = CATEGORIAS.find((c) => n(c) === n(cat)) || null;
  if (!categoria) return { categoria: null, subcategoria: null };
  const subcategoria = sub ? ((SUBCATEGORIAS[categoria] || []).find((s) => n(s) === n(sub)) || null) : null;
  return { categoria, subcategoria };
}

function _normalizarMeio(txt, padrao) {
  const n = ParserMensagem.normalizar(txt || '');
  if (!n) return padrao;
  if (n.includes('cart') || n.includes('cred')) return 'cartao';
  if (n.includes('pix') || n.includes('deb') || n.includes('transf') || n.includes('conta')) return 'pix';
  return 'outro';
}

// Retorna itens no formato da revisão em lote
function _itensDeCSV(texto) {
  const linhas = _parseCSV(texto);
  if (linhas.length < 2) return { erro: 'Arquivo vazio ou sem cabeçalho.' };
  const mapa = _mapearColunas(linhas[0]);
  if (mapa.data == null || mapa.valor == null || mapa.descricao == null) {
    return { erro: 'Não reconheci as colunas. O CSV precisa ter cabeçalho com data, descrição e valor.' };
  }

  const brutos = linhas.slice(1).map((c) => ({
    data: _parseDataBR(c[mapa.data]),
    descricao: (c[mapa.descricao] || '').trim(),
    valor: _parseValorBR(c[mapa.valor]),
    categoria: mapa.categoria != null ? c[mapa.categoria] : '',
    subcategoria: mapa.subcategoria != null ? c[mapa.subcategoria] : '',
    meio: mapa.meio != null ? c[mapa.meio] : '',
    parcelas: mapa.parcelas != null ? parseInt(c[mapa.parcelas], 10) || 1 : 1,
  })).filter((b) => b.data && b.valor != null && b.valor !== 0 && b.descricao);

  // Fatura de cartão costuma vir com compras positivas e pagamentos/estornos negativos
  const positivos = brutos.filter((b) => b.valor > 0).length;
  const ehFatura = brutos.length > 0 && positivos / brutos.length > 0.7 && mapa.categoria == null;

  return {
    ehFatura,
    itens: brutos.map((b) => {
      const despesa = ehFatura ? b.valor > 0 : b.valor < 0;
      const cat = _resolverCategoriaTexto(b.categoria, b.subcategoria);
      return {
        descricao: b.descricao,
        valorAbs: Math.abs(b.valor),
        receita: !despesa,
        data_evento: b.data,
        meio: _normalizarMeio(b.meio, ehFatura ? 'cartao' : 'pix'),
        parcelas: b.parcelas,
        categoria: cat.categoria,
        subcategoria: cat.subcategoria,
        avisoInicial: ehFatura && !despesa ? 'Crédito na fatura (pagamento ou estorno) — normalmente não entra' : '',
      };
    }),
  };
}

// ===== OFX =====

function _itensDeOFX(texto) {
  const blocos = texto.split(/<STMTTRN>/i).slice(1);
  if (!blocos.length) return { erro: 'Nenhuma transação encontrada no OFX.' };
  const ehCartao = /<CCSTMTRS>|<CREDITCARDMSGSRSV1>/i.test(texto);
  const tag = (bloco, nome) => {
    const m = bloco.match(new RegExp(`<${nome}>([^<\\r\\n]*)`, 'i'));
    return m ? m[1].trim() : '';
  };
  const itens = blocos.map((b) => {
    const valor = parseFloat(tag(b, 'TRNAMT').replace(',', '.'));
    const descricao = tag(b, 'MEMO') || tag(b, 'NAME');
    return {
      descricao,
      valorAbs: Math.abs(valor),
      receita: valor > 0,
      data_evento: _parseDataBR(tag(b, 'DTPOSTED')),
      meio: ehCartao ? 'cartao' : 'pix',
      parcelas: 1,
      categoria: null,
      subcategoria: null,
      avisoInicial: ehCartao && valor > 0 ? 'Crédito na fatura (pagamento ou estorno) — normalmente não entra' : '',
    };
  }).filter((i) => i.data_evento && isFinite(i.valorAbs) && i.valorAbs > 0 && i.descricao);
  return { itens, ehFatura: ehCartao };
}

// ===== ENRIQUECIMENTO: sugestão de categoria, parcelas antigas e duplicatas =====

async function _enriquecerItens(itens) {
  if (!_indiceHistorico) await carregarIndiceSugestoes();

  for (const it of itens) {
    it.aviso = it.avisoInicial || '';
    it.incluir = !it.aviso;
    if (!it.categoria) {
      const sug = buscarSugestao(it.descricao);
      if (sug && CATEGORIAS.includes(sug.categoria)) {
        // Não sugere receita para despesa nem o contrário
        const ehRec = TIPO_POR_CATEGORIA[sug.categoria] === 'Receita';
        if (ehRec === !!it.receita) { it.categoria = sug.categoria; it.subcategoria = sug.subcategoria || null; }
      }
    }
    // Parcela "2/5" de compra anterior: provavelmente já foi lançada quando a compra foi registrada
    const mParc = it.descricao.match(/(?:parc(?:ela)?\.?\s*)?(\d{1,2})\s*\/\s*(\d{1,2})\b/i);
    if (mParc && it.parcelas === 1) {
      const atual = +mParc[1], total = +mParc[2];
      if (total > 1 && atual <= total && atual > 1) {
        it.incluir = false;
        it.aviso = `Parcela ${atual}/${total} — já entra pelo lançamento da compra original`;
      }
    }
  }

  // Duplicatas: mesmo valor, data até ±2 dias
  const datas = itens.map((i) => i.data_evento).sort();
  if (!datas.length) return itens;
  const ini = adicionarDias(datas[0], -3), fim = adicionarDias(datas[datas.length - 1], 3);
  const { data: existentes } = await buscarLancamentosPorPeriodo(ini, fim);
  for (const it of itens) {
    const dup = (existentes || []).find((l) =>
      Math.abs(Math.abs(l.valor) - it.valorAbs) < 0.01 &&
      Math.abs(_diasEntre(l.data_evento, it.data_evento)) <= 2
    );
    if (dup) {
      it.incluir = false;
      it.aviso = `Possível duplicata de "${dup.descricao}" (${formatarData(dup.data_evento)})`;
    }
  }
  return itens;
}

function adicionarDias(iso, dias) {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

function _diasEntre(a, b) {
  return (Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000;
}

// ===== FLUXO DE IMPORTAÇÃO =====

function abrirImportacao() {
  abrirBottomSheet(`
    <h2 style="margin-bottom:var(--esp-sm);font-size:var(--tam-lg)">📥 Importar arquivo</h2>
    <p class="texto-secundario" style="font-size:var(--tam-sm);margin-bottom:var(--esp-md)">
      Aceita <strong>CSV</strong> (extrato ou fatura exportados do banco, ou planilha salva como CSV)
      e <strong>OFX</strong>. Você revisa tudo antes de salvar.
    </p>
    <div class="form-grupo">
      <input type="file" id="imp-arquivo" accept=".csv,.ofx,.txt,text/csv" />
    </div>
    <details class="importacao-ajuda">
      <summary>Formato de planilha recomendado</summary>
      <p>Cabeçalho na primeira linha. Colunas obrigatórias: <code>data</code>, <code>descricao</code>, <code>valor</code>.
      Opcionais: <code>categoria</code>, <code>subcategoria</code>, <code>meio</code> (cartao/pix/outro), <code>parcelas</code>.</p>
      <pre>data;descricao;valor;categoria;subcategoria;meio;parcelas
05/11/2026;Supermercado Pão;-412,30;Alimentação;Supermercado;cartao;1
10/11/2026;Geladeira;-3600,00;Moradia;Decoração e outros;cartao;10
15/11/2026;Salário;15000,00;Renda Principal;Guilherme HNK;pix;1</pre>
      <p>Despesas negativas, receitas positivas. Em fatura de cartão (compras positivas), o app detecta e inverte sozinho.
      Com <code>parcelas</code> &gt; 1, o valor é o total da compra e as parcelas são geradas nos meses seguintes.</p>
    </details>
    <div id="imp-status"></div>
  `);

  document.getElementById('imp-arquivo').onchange = async (e) => {
    const arquivo = e.target.files[0];
    if (!arquivo) return;
    const status = document.getElementById('imp-status');
    status.innerHTML = '<div class="loading">Lendo arquivo…</div>';
    try {
      const texto = await _lerArquivoTexto(arquivo);
      const ehOFX = /\.ofx$/i.test(arquivo.name) || /<OFX>/i.test(texto);
      const res = ehOFX ? _itensDeOFX(texto) : _itensDeCSV(texto);
      if (res.erro) { status.innerHTML = `<p class="erro">${_escHtml(res.erro)}</p>`; return; }
      if (!res.itens.length) { status.innerHTML = '<p class="erro">Nenhuma linha válida encontrada.</p>'; return; }
      await _enriquecerItens(res.itens);
      abrirRevisaoLote(res.itens, {
        titulo: `Revisar importação (${res.itens.length})`,
        nota: res.ehFatura ? 'Detectado como fatura de cartão: valores positivos tratados como despesa.' : '',
      });
    } catch (err) {
      console.error('abrirImportacao:', err);
      status.innerHTML = '<p class="erro">Não consegui ler o arquivo.</p>';
    }
  };
}

// Lê como UTF-8; se aparecerem caracteres inválidos, relê como Latin-1 (comum em bancos brasileiros)
async function _lerArquivoTexto(arquivo) {
  const buffer = await arquivo.arrayBuffer();
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('�')) return utf8;
  return new TextDecoder('windows-1252').decode(buffer);
}

// ===== REVISÃO EM LOTE =====

let _loteItens = [];
let _loteAoSalvar = null;
let _lotePendentes = null; // registros ainda não gravados após falha parcial

function _opcoesCategoria(catSel, subSel) {
  let html = '<option value="">⚠️ Sem categoria (revisar depois)</option>';
  for (const cat of CATEGORIAS) {
    html += `<optgroup label="${_escHtml(cat)}">`;
    html += `<option value="${_escHtml(cat)}||" ${catSel === cat && !subSel ? 'selected' : ''}>${_escHtml(cat)}</option>`;
    for (const sub of SUBCATEGORIAS[cat] || []) {
      html += `<option value="${_escHtml(cat)}||${_escHtml(sub)}" ${catSel === cat && subSel === sub ? 'selected' : ''}>${_escHtml(cat)} › ${_escHtml(sub)}</option>`;
    }
    html += '</optgroup>';
  }
  return html;
}

function _sinalItem(it) {
  if (it.categoria) return TIPO_POR_CATEGORIA[it.categoria] === 'Receita' ? 1 : -1;
  return it.receita ? 1 : -1;
}

function abrirRevisaoLote(itens, { titulo = 'Revisar lançamentos', nota = '', aoSalvar = null } = {}) {
  _loteItens = itens;
  _loteAoSalvar = aoSalvar;
  _lotePendentes = null;

  const linhas = itens.map((it, i) => `
    <div class="lote-item ${it.incluir ? '' : 'lote-item--off'}" data-i="${i}">
      <div class="lote-item__topo">
        <label class="lote-item__check"><input type="checkbox" ${it.incluir ? 'checked' : ''} onchange="_loteToggle(${i}, this.checked)" /></label>
        <input class="lote-item__desc" value="${_escHtml(it.descricao)}" onchange="_loteItens[${i}].descricao=this.value" />
        <span class="lote-item__valor ${_sinalItem(it) > 0 ? 'positivo' : 'negativo'}" id="lote-valor-${i}">
          ${formatarMoeda(_sinalItem(it) * it.valorAbs)}
        </span>
      </div>
      <div class="lote-item__meta">
        <input type="date" value="${it.data_evento}" onchange="_loteItens[${i}].data_evento=this.value" />
        <select onchange="_loteItens[${i}].meio=this.value">
          ${MEIOS.map((m) => `<option value="${m}" ${it.meio === m ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
        ${it.parcelas > 1 ? `<span class="lote-item__parc">${it.parcelas}x de ${formatarMoeda(it.valorAbs / it.parcelas)}</span>` : ''}
      </div>
      <select class="lote-item__cat" onchange="_loteMudarCat(${i}, this.value)">${_opcoesCategoria(it.categoria, it.subcategoria)}</select>
      ${it.aviso ? `<div class="lote-item__aviso">⚠️ ${_escHtml(it.aviso)}</div>` : ''}
    </div>
  `).join('');

  abrirBottomSheet(`
    <h2 style="margin-bottom:var(--esp-xs);font-size:var(--tam-lg)">${_escHtml(titulo)}</h2>
    ${nota ? `<p class="texto-secundario" style="font-size:var(--tam-sm)">${_escHtml(nota)}</p>` : ''}
    <div class="lote-lista">${linhas}</div>
    <div class="lote-rodape">
      <span id="lote-resumo" class="texto-secundario"></span>
      <button class="btn btn--primario" id="lote-salvar" onclick="_loteSalvar()">Salvar</button>
    </div>
  `);
  _loteAtualizarResumo();
}

function _loteToggle(i, marcado) {
  _loteItens[i].incluir = marcado;
  document.querySelector(`.lote-item[data-i="${i}"]`).classList.toggle('lote-item--off', !marcado);
  _loteAtualizarResumo();
}

function _loteMudarCat(i, valor) {
  const [cat, sub] = valor ? valor.split('||') : ['', ''];
  const it = _loteItens[i];
  it.categoria = cat || null;
  it.subcategoria = sub || null;
  const el = document.getElementById(`lote-valor-${i}`);
  const s = _sinalItem(it);
  el.textContent = formatarMoeda(s * it.valorAbs);
  el.className = `lote-item__valor ${s > 0 ? 'positivo' : 'negativo'}`;
  _loteAtualizarResumo();
}

function _loteAtualizarResumo() {
  const sel = _loteItens.filter((i) => i.incluir);
  const semCat = sel.filter((i) => !i.categoria).length;
  const el = document.getElementById('lote-resumo');
  if (el) el.textContent = `${sel.length} selecionado${sel.length !== 1 ? 's' : ''}${semCat ? ` · ${semCat} sem categoria` : ''}`;
}

// Converte item da revisão em registro(s) de fp_lancamentos
function _loteParaLancamentos(it) {
  const cat = it.categoria || '';
  const tipo = cat ? (TIPO_POR_CATEGORIA[cat] || 'Variável') : (it.receita ? 'Receita' : 'Variável');
  const descricao = cat ? it.descricao.trim() : `⚠️ ${it.descricao.trim().replace(/^⚠️\s*/, '')}`;
  const base = {
    descricao,
    valor: _sinalItem(it) * it.valorAbs,
    data_evento: it.data_evento,
    categoria: cat,
    subcategoria: it.subcategoria || null,
    meio: it.meio || 'outro',
    tipo,
    status: 'realizado',
  };
  return it.parcelas > 1 ? gerarParcelas(base, it.parcelas) : [base];
}

async function _loteSalvar() {
  const selecionados = _loteItens.filter((i) => i.incluir);
  if (!selecionados.length) { mostrarToast('Nada selecionado.', 'erro'); return; }
  const btn = document.getElementById('lote-salvar');
  btn.disabled = true;
  btn.textContent = 'Salvando…';

  // Após falha parcial, retoma só o que faltou (evita duplicar o que já foi gravado)
  if (!_lotePendentes) _lotePendentes = selecionados.flatMap(_loteParaLancamentos);
  while (_lotePendentes.length) {
    const { error } = await inserirLancamentosEmLote(_lotePendentes.slice(0, 200));
    if (error) {
      mostrarToast(`Erro ao salvar — faltam ${_lotePendentes.length} registros. Toque para tentar de novo.`, 'erro');
      btn.disabled = false;
      btn.textContent = 'Tentar de novo';
      return;
    }
    _lotePendentes = _lotePendentes.slice(200);
  }
  _lotePendentes = null;

  invalidarIndiceSugestoes();
  fecharBottomSheet();
  mostrarToast(`${selecionados.length} lançamento${selecionados.length !== 1 ? 's' : ''} salvo${selecionados.length !== 1 ? 's' : ''}!`, 'sucesso');
  if (_loteAoSalvar) _loteAoSalvar();
  else if (typeof viewAtual !== 'undefined' && VIEWS[viewAtual]) VIEWS[viewAtual]();
}
