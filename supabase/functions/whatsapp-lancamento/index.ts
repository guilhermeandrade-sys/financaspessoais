// Edge Function: recebe mensagens do WhatsApp (Meta WhatsApp Cloud API) e cria lançamentos.
//
// Mensagens aceitas (mesmo formato do "⚡ Por mensagem" do app, uma por linha):
//   mercado 150 · uber 32,50 pix · tênis 600 em 3x · ontem padaria 18 · jantar 230 #lazer/bares
// Comandos:
//   resumo   → gasto do mês e principais categorias
//   desfazer → apaga o último envio feito pelo WhatsApp (até 10 min depois)
//   ajuda    → exemplos de uso
//
// Variáveis de ambiente (Supabase → Edge Functions → Secrets):
//   WHATSAPP_TOKEN               token de acesso permanente da Meta (System User)
//   WHATSAPP_VERIFY_TOKEN        texto qualquer, repetido na configuração do webhook na Meta
//   WHATSAPP_APP_SECRET          "App secret" do app na Meta (valida a assinatura do webhook)
//   WHATSAPP_NUMEROS_AUTORIZADOS números que podem lançar, só dígitos com DDI, separados por vírgula (ex: 5511999990000,5511988880000)
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY  fornecidas automaticamente pelo Supabase
//
// Deploy: supabase functions deploy whatsapp-lancamento --no-verify-jwt

import { createClient } from 'jsr:@supabase/supabase-js@2';
import '../_shared/parser-mensagem.js';

// deno-lint-ignore no-explicit-any
const Parser = (globalThis as any).ParserMensagem;

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const TOKEN = Deno.env.get('WHATSAPP_TOKEN') ?? '';
const VERIFY_TOKEN = Deno.env.get('WHATSAPP_VERIFY_TOKEN') ?? '';
const APP_SECRET = Deno.env.get('WHATSAPP_APP_SECRET') ?? '';
const AUTORIZADOS = (Deno.env.get('WHATSAPP_NUMEROS_AUTORIZADOS') ?? '')
  .split(',').map((n) => n.replace(/\D/g, '')).filter(Boolean);

const MARCA_ORIGEM = 'via WhatsApp';

// ===== Utilidades =====

function hojeSaoPaulo(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function moeda(v: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
}

function dataBR(iso: string): string {
  const [a, m, d] = iso.split('-');
  return `${d}/${m}${a === hojeSaoPaulo().slice(0, 4) ? '' : '/' + a}`;
}

function adicionarMeses(iso: string, meses: number): string {
  const [ano, mes, dia] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(ano, mes - 1 + meses, dia));
  if (d.getUTCDate() !== dia) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

async function assinaturaValida(corpo: string, cabecalho: string | null): Promise<boolean> {
  if (!APP_SECRET) return false; // segredo obrigatório: sem ele qualquer um poderia lançar
  if (!cabecalho?.startsWith('sha256=')) return false;
  const chave = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(APP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const assinatura = await crypto.subtle.sign('HMAC', chave, new TextEncoder().encode(corpo));
  const hex = [...new Uint8Array(assinatura)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const esperado = cabecalho.slice(7);
  if (hex.length !== esperado.length) return false;
  let dif = 0;
  for (let i = 0; i < hex.length; i++) dif |= hex.charCodeAt(i) ^ esperado.charCodeAt(i);
  return dif === 0;
}

async function responder(phoneNumberId: string, para: string, texto: string) {
  const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: para, type: 'text', text: { body: texto } }),
  });
  if (!resp.ok) console.error('responder: erro ao enviar resposta', resp.status, await resp.text());
}

// ===== Categorias =====

type Categorias = { mapa: Record<string, string[]>; tipo: Record<string, string> };

async function carregarCategorias(): Promise<Categorias> {
  const [{ data: cats, error: e1 }, { data: subs, error: e2 }] = await Promise.all([
    db.from('fp_categorias').select('nome, tipo').eq('ativa', true),
    db.from('fp_subcategorias').select('categoria, nome'),
  ]);
  if (e1 || e2) console.error('carregarCategorias:', e1 ?? e2);
  const mapa: Record<string, string[]> = {};
  const tipo: Record<string, string> = {};
  for (const c of cats ?? []) { mapa[c.nome] = []; tipo[c.nome] = c.tipo; }
  for (const s of subs ?? []) (mapa[s.categoria] ??= []).push(s.nome);
  return { mapa, tipo };
}

// Sugere categoria pelo histórico: último lançamento classificado com a mesma palavra-chave
async function sugerirPeloHistorico(descricao: string) {
  const palavras = Parser.normalizar(descricao).split(' ').filter((p: string) => p.length >= 3);
  for (const p of palavras) {
    const { data } = await db.from('fp_lancamentos')
      .select('categoria, subcategoria')
      .ilike('descricao', `%${p}%`)
      .neq('categoria', '')
      .order('data_evento', { ascending: false })
      .limit(1);
    if (data?.length) return data[0];
  }
  return null;
}

// ===== Comandos =====

async function comandoResumo(): Promise<string> {
  const hoje = hojeSaoPaulo();
  const inicio = hoje.slice(0, 8) + '01';
  const { data, error } = await db.from('fp_lancamentos')
    .select('valor, categoria').gte('data_evento', inicio)
    .lt('data_evento', adicionarMeses(inicio, 1)).eq('status', 'realizado');
  if (error) { console.error('comandoResumo:', error); return 'Não consegui buscar o resumo agora.'; }
  let despesa = 0, receita = 0;
  const porCat: Record<string, number> = {};
  for (const l of data ?? []) {
    if (l.valor > 0) receita += l.valor;
    else { despesa += -l.valor; porCat[l.categoria || 'Sem categoria'] = (porCat[l.categoria || 'Sem categoria'] ?? 0) - l.valor; }
  }
  const top = Object.entries(porCat).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([c, v]) => `• ${c}: ${moeda(v)}`).join('\n');
  return `📊 *Mês atual*\nDespesas: ${moeda(despesa)}\nReceitas: ${moeda(receita)}\nSaldo: ${moeda(receita - despesa)}${top ? `\n\n${top}` : ''}`;
}

async function comandoDesfazer(): Promise<string> {
  const limite = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { data: ultimo } = await db.from('fp_lancamentos')
    .select('created_at').eq('observacao', MARCA_ORIGEM).gte('created_at', limite)
    .order('created_at', { ascending: false }).limit(1);
  if (!ultimo?.length) return 'Nada para desfazer (só vale para envios dos últimos 10 minutos).';
  const { data: apagados, error } = await db.from('fp_lancamentos')
    .delete().eq('observacao', MARCA_ORIGEM).eq('created_at', ultimo[0].created_at).select('descricao');
  if (error) { console.error('comandoDesfazer:', error); return 'Erro ao desfazer.'; }
  return `↩️ Removido: ${(apagados ?? []).map((a) => a.descricao).join(', ')}`;
}

const AJUDA = `Mande uma despesa por linha:
• mercado 150
• uber 32,50 pix
• tênis 600 em 3x
• ontem padaria 18,90
• 12/11 farmácia 45
• jantar 230 #lazer/bares
• recebi freela 2000 #renda extra

Comandos: *resumo*, *desfazer*, *ajuda*`;

// ===== Lançamentos =====

async function processarTexto(texto: string): Promise<string> {
  const cmd = Parser.normalizar(texto);
  if (['ajuda', 'help', '?', 'oi', 'ola'].includes(cmd)) return AJUDA;
  if (['resumo', 'saldo', 'gastos'].includes(cmd)) return comandoResumo();
  if (['desfazer', 'apagar', 'cancelar'].includes(cmd)) return comandoDesfazer();

  const cats = await carregarCategorias();
  const resultados = Parser.interpretarVariasLinhas(texto, { hoje: hojeSaoPaulo(), categorias: cats.mapa });
  const registros: Record<string, unknown>[] = [];
  const linhasResposta: string[] = [];

  for (const r of resultados) {
    if (!r.ok) { linhasResposta.push(`❌ "${r.linha}": ${r.erro}`); continue; }

    let { categoria, subcategoria } = r;
    if (!categoria) {
      const sug = await sugerirPeloHistorico(r.descricao);
      const ehReceita = sug ? cats.tipo[sug.categoria] === 'Receita' : false;
      if (sug && ehReceita === r.receita) { categoria = sug.categoria; subcategoria = sug.subcategoria; }
    }
    const tipo = categoria ? (cats.tipo[categoria] ?? 'Variável') : (r.receita ? 'Receita' : 'Variável');
    const sinal = tipo === 'Receita' ? 1 : -1;
    const base = {
      descricao: categoria ? r.descricao : `⚠️ ${r.descricao}`, // sem categoria → aparece em "A revisar" no app
      valor: sinal * r.valor,
      data_evento: r.data_evento,
      categoria: categoria ?? '',
      subcategoria: subcategoria ?? null,
      meio: r.meio,
      tipo,
      status: 'realizado',
      observacao: MARCA_ORIGEM,
    };

    if (r.parcelas > 1) {
      const grupo = crypto.randomUUID();
      const valorParcela = Math.round((r.valor / r.parcelas) * 100) / 100;
      for (let i = 1; i <= r.parcelas; i++) {
        const v = i === r.parcelas ? +(r.valor - valorParcela * (r.parcelas - 1)).toFixed(2) : valorParcela;
        registros.push({
          ...base, valor: sinal * v, data_evento: adicionarMeses(r.data_evento, i - 1),
          descricao: `${base.descricao} ${i}/${r.parcelas}`, parcela_atual: i, parcela_total: r.parcelas, grupo_parcelas: grupo,
        });
      }
    } else {
      registros.push(base);
    }

    const catTxt = categoria ? `${categoria}${subcategoria ? ' › ' + subcategoria : ''}` : '⚠️ sem categoria (revise no app)';
    const parcTxt = r.parcelas > 1 ? ` em ${r.parcelas}x de ${moeda(r.valor / r.parcelas)}` : '';
    linhasResposta.push(`✅ ${r.descricao} — ${moeda(r.valor)}${parcTxt}\n    ${dataBR(r.data_evento)} · ${r.meio} · ${catTxt}`);
  }

  if (registros.length) {
    const { error } = await db.from('fp_lancamentos').insert(registros);
    if (error) {
      console.error('processarTexto: erro ao inserir', error);
      return '⚠️ Não consegui salvar agora. Tente de novo em instantes.';
    }
    linhasResposta.push('\nErrou? Mande *desfazer*.');
  }
  return linhasResposta.join('\n') || AJUDA;
}

// ===== Handler HTTP =====

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Verificação do webhook pela Meta
  if (req.method === 'GET') {
    if (url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === VERIFY_TOKEN && VERIFY_TOKEN) {
      return new Response(url.searchParams.get('hub.challenge') ?? '', { status: 200 });
    }
    return new Response('Proibido', { status: 403 });
  }
  if (req.method !== 'POST') return new Response('Método não permitido', { status: 405 });

  const corpo = await req.text();
  if (!(await assinaturaValida(corpo, req.headers.get('x-hub-signature-256')))) {
    console.error('webhook: assinatura inválida');
    return new Response('Assinatura inválida', { status: 401 });
  }

  try {
    const payload = JSON.parse(corpo);
    for (const entrada of payload.entry ?? []) {
      for (const mudanca of entrada.changes ?? []) {
        const valor = mudanca.value ?? {};
        const phoneNumberId = valor.metadata?.phone_number_id;
        for (const msg of valor.messages ?? []) {
          const de = String(msg.from ?? '');
          if (!AUTORIZADOS.includes(de)) {
            console.warn('webhook: número não autorizado', de);
            continue;
          }
          if (msg.type !== 'text') {
            await responder(phoneNumberId, de, 'Por enquanto só entendo mensagens de texto. Mande *ajuda* para ver exemplos.');
            continue;
          }
          const resposta = await processarTexto(msg.text?.body ?? '');
          await responder(phoneNumberId, de, resposta);
        }
      }
    }
  } catch (e) {
    console.error('webhook: erro ao processar', e);
  }
  // Sempre 200 para a Meta não reenviar a mesma mensagem
  return new Response('ok', { status: 200 });
});
