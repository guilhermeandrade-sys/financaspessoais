// Interpretador de mensagens em linguagem natural → lançamento
// Fonte única usada pelo app (script clássico, via globalThis) e pela Edge Function do WhatsApp (import ES).
// Sem dependências de DOM ou de Supabase.
//
// Exemplos aceitos (uma mensagem por linha):
//   mercado 150
//   uber 32,50 pix
//   tênis 600 em 3x cartão
//   ontem padaria 18,90
//   12/11 farmácia 45
//   jantar 230 #lazer/bares
//   recebi freela 2.500 #renda extra

(function () {
  const PALAVRAS_MEIO = {
    pix: 'pix', transferencia: 'pix', ted: 'pix', debito: 'pix', dinheiro: 'outro', boleto: 'outro',
    cartao: 'cartao', credito: 'cartao', cc: 'cartao',
  };
  const PALAVRAS_RECEITA = ['recebi', 'receita', 'entrada', 'ganhei'];
  const PALAVRAS_RUIDO = ['gastei', 'paguei', 'comprei', 'no', 'na', 'em', 'de', 'do', 'da', 'com', 'reais', 'rs', 'r$', 'por', 'valor'];

  function normalizar(texto) {
    return (texto || '')
      .toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _isoDe(ano, mes, dia) {
    return `${ano}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
  }

  function _somarDias(iso, dias) {
    const [a, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(a, m - 1, d + dias));
    return dt.toISOString().slice(0, 10);
  }

  // "1.234,56" | "1234,56" | "1234.56" | "45" → número
  function _parseValor(bruto) {
    let s = bruto.replace(/^r\$\s*/i, '');
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(',', '.');
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
  }

  // Resolve "#lazer/bares" contra o mapa { categoria: [subcategorias] }
  function _resolverCategoria(tag, categorias) {
    const [catTxt, subTxt] = tag.split('/').map((s) => normalizar(s.replace(/[_-]/g, ' ')));
    const nomes = Object.keys(categorias || {});
    const cat = nomes.find((c) => normalizar(c) === catTxt)
      || nomes.find((c) => normalizar(c).startsWith(catTxt));
    if (!cat) return null;
    let sub = null;
    if (subTxt) {
      const subs = categorias[cat] || [];
      sub = subs.find((s) => normalizar(s) === subTxt)
        || subs.find((s) => normalizar(s).startsWith(subTxt))
        || subs.find((s) => normalizar(s).includes(subTxt))
        || null;
      if (!sub) return null; // subcategoria informada mas não reconhecida
    }
    return { categoria: cat, subcategoria: sub };
  }

  /**
   * Interpreta uma linha de texto.
   * @param {string} texto
   * @param {{ hoje: string, categorias?: Object<string,string[]> }} opcoes  hoje = 'YYYY-MM-DD'
   * @returns {{ ok: boolean, erro?: string, descricao?: string, valor?: number, parcelas?: number,
   *            meio?: string, data_evento?: string, categoria?: string|null, subcategoria?: string|null,
   *            receita?: boolean }}
   */
  function interpretarMensagem(texto, opcoes) {
    const hoje = opcoes.hoje;
    let resto = ` ${(texto || '').trim()} `;
    if (!resto.trim()) return { ok: false, erro: 'Mensagem vazia' };

    // 1. Categoria explícita: #categoria ou #categoria/subcategoria (permite espaços até o fim da linha ou próximo #)
    let categoria = null, subcategoria = null;
    const mTag = resto.match(/#([^#\d]+?)(?=\s+\d|\s*$|\s+#)/);
    if (mTag) {
      // Tenta casar com o maior número de palavras possível; o que sobrar volta para a descrição
      const palavrasTag = mTag[1].trim().split(/\s+/);
      let sobra = mTag[1].trim();
      for (let n = palavrasTag.length; n >= 1; n--) {
        const r = _resolverCategoria(palavrasTag.slice(0, n).join(' '), opcoes.categorias);
        if (r) {
          categoria = r.categoria; subcategoria = r.subcategoria;
          sobra = palavrasTag.slice(n).join(' ');
          break;
        }
      }
      resto = resto.replace(mTag[0], ` ${sobra} `);
    }

    // 2. Data: "hoje", "ontem", "anteontem", "dd/mm", "dd/mm/aaaa", "dia dd"
    let data = hoje;
    const [anoHoje, mesHoje] = hoje.split('-').map(Number);
    const norm = (s) => normalizar(s);
    let m;
    if ((m = resto.match(/\s(anteontem)\s/i))) { data = _somarDias(hoje, -2); resto = resto.replace(m[0], ' '); }
    else if ((m = resto.match(/\s(ontem)\s/i))) { data = _somarDias(hoje, -1); resto = resto.replace(m[0], ' '); }
    else if ((m = resto.match(/\s(hoje)\s/i))) { resto = resto.replace(m[0], ' '); }
    if ((m = resto.match(/\s(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s/))) {
      let ano = m[3] ? Number(m[3]) : anoHoje;
      if (ano < 100) ano += 2000;
      const mes = Number(m[2]), dia = Number(m[1]);
      // Sem ano e mês posterior ao atual → assume ano anterior (ex: "28/12" digitado em janeiro)
      if (!m[3] && mes > mesHoje + 1) ano -= 1;
      if (mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31) {
        data = _isoDe(ano, mes, dia);
        resto = resto.replace(m[0], ' ');
      }
    } else if ((m = resto.match(/\sdia\s(\d{1,2})\s/i))) {
      const dia = Number(m[1]);
      if (dia >= 1 && dia <= 31) {
        let mes = mesHoje, ano = anoHoje;
        if (dia > Number(hoje.slice(8, 10))) { mes -= 1; if (mes < 1) { mes = 12; ano -= 1; } }
        data = _isoDe(ano, mes, dia);
        resto = resto.replace(m[0], ' ');
      }
    }

    // 3. Parcelas: "3x", "em 3x", "3 vezes", "10 parcelas"
    let parcelas = 1;
    if ((m = resto.match(/\s(?:em\s)?(\d{1,2})\s?(?:x|vezes|parcelas)\s/i))) {
      parcelas = Math.max(1, Math.min(48, Number(m[1])));
      resto = resto.replace(m[0], ' ');
    }

    // 4. Valor: último número com cara de dinheiro
    const reValor = /(?:r\$\s*)?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|(?:r\$\s*)?\d+(?:[.,]\d{1,2})?/gi;
    const candidatos = [...resto.matchAll(reValor)];
    if (!candidatos.length) return { ok: false, erro: 'Não encontrei o valor' };
    const escolhido = candidatos[candidatos.length - 1];
    const valor = _parseValor(escolhido[0]);
    if (!valor || valor <= 0) return { ok: false, erro: 'Valor inválido' };
    resto = resto.slice(0, escolhido.index) + ' ' + resto.slice(escolhido.index + escolhido[0].length);

    // 5. Meio de pagamento e marcador de receita
    let meio = null;
    let receita = /^\s*\+/.test(texto);
    const palavras = resto.replace(/^\s*\+/, ' ').split(/\s+/).filter(Boolean);
    const descPalavras = [];
    for (const p of palavras) {
      const n = norm(p).replace(/[^a-z0-9$]/g, '');
      if (PALAVRAS_MEIO[n] && !meio) { meio = PALAVRAS_MEIO[n]; continue; }
      if (PALAVRAS_RECEITA.includes(n)) { receita = true; continue; }
      descPalavras.push(p);
    }
    // Remove palavras de ruído só nas pontas ("gastei 50 no mercado" → "mercado")
    while (descPalavras.length && PALAVRAS_RUIDO.includes(norm(descPalavras[0]))) descPalavras.shift();
    while (descPalavras.length && PALAVRAS_RUIDO.includes(norm(descPalavras[descPalavras.length - 1]))) descPalavras.pop();

    let descricao = descPalavras.join(' ').replace(/\s+/g, ' ').trim();
    if (!descricao) descricao = subcategoria || categoria || '';
    if (!descricao) return { ok: false, erro: 'Faltou a descrição' };
    descricao = descricao.charAt(0).toUpperCase() + descricao.slice(1);

    return {
      ok: true,
      descricao,
      valor: Math.round(valor * 100) / 100,
      parcelas,
      meio: meio || (receita ? 'pix' : 'cartao'),
      data_evento: data,
      categoria,
      subcategoria,
      receita,
    };
  }

  // Divide um texto com várias linhas em lançamentos
  function interpretarVariasLinhas(texto, opcoes) {
    return (texto || '')
      .split(/\r?\n|;/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((linha) => ({ linha, ...interpretarMensagem(linha, opcoes) }));
  }

  globalThis.ParserMensagem = { interpretarMensagem, interpretarVariasLinhas, normalizar };
})();
