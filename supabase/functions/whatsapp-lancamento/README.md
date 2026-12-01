# Bot de WhatsApp — lançar despesas por mensagem

Você manda `mercado 150` para um número de WhatsApp e o lançamento aparece no app, com resposta de confirmação.

Usa a **WhatsApp Cloud API oficial da Meta** (gratuita para mensagens iniciadas por você, dentro da janela de 24h) e uma **Edge Function** no Supabase que já hospeda o banco.

## 1. Criar o app na Meta (≈15 min, uma vez)

1. Acesse https://developers.facebook.com/apps → **Criar app** → tipo **Empresa** → adicione o produto **WhatsApp**.
2. Em **WhatsApp › Configuração da API** a Meta dá um número de teste gratuito. Cadastre o seu número e o da Li como destinatários
   (ou registre um número próprio — um chip dedicado é o ideal, pois o número não pode estar em uso no app do WhatsApp).
3. Anote:
   - **Phone number ID** (não precisa configurar, vem no webhook)
   - **Token de acesso**: para não expirar, crie em *Configurações do negócio › Usuários do sistema* um token permanente com permissão `whatsapp_business_messaging`.
   - **App secret**: *Configurações do app › Básico*.

## 2. Publicar a função no Supabase

```bash
supabase login
supabase link --project-ref crwyhklydsgjnclqetio

supabase secrets set \
  WHATSAPP_TOKEN="<token permanente>" \
  WHATSAPP_APP_SECRET="<app secret>" \
  WHATSAPP_VERIFY_TOKEN="<invente um texto, ex: financas-gui-li-2026>" \
  WHATSAPP_NUMEROS_AUTORIZADOS="5511999990000,5511988880000"

supabase functions deploy whatsapp-lancamento --no-verify-jwt
```

`--no-verify-jwt` é necessário porque a Meta não envia JWT do Supabase; a segurança vem da
assinatura HMAC (`WHATSAPP_APP_SECRET`) e da lista de números autorizados.

## 3. Ligar o webhook

Na Meta, **WhatsApp › Configuração › Webhook**:

- **URL de callback:** `https://crwyhklydsgjnclqetio.supabase.co/functions/v1/whatsapp-lancamento`
- **Token de verificação:** o mesmo `WHATSAPP_VERIFY_TOKEN`
- Clique em **Verificar e salvar** e assine o campo **messages**.

## 4. Usar

Mande para o número do bot (uma despesa por linha):

```
mercado 150
uber 32,50 pix
tênis 600 em 3x
ontem padaria 18,90
jantar 230 #lazer/bares
recebi freela 2000 #renda extra
```

Comandos: `resumo` (gastos do mês), `desfazer` (apaga o último envio, até 10 min), `ajuda`.

Lançamentos sem categoria identificada chegam com ⚠️ e aparecem em **Lançamentos › A revisar** no app.

## Logs

`supabase functions logs whatsapp-lancamento` ou no painel do Supabase › Edge Functions.
