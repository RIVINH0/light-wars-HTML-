# LIGHT WARS — servidor de salas

O jogo (HTML) + o servidor que as **salas online** precisam. O Netlify sozinho não
consegue: ele só entrega arquivos parados, não mantém conexão WebSocket aberta nem
responde o `/health`. É exatamente por isso que apareceu
*"O servidor online não respondeu em /health"*.

Este pacote roda os dois no **mesmo endereço**, então não precisa configurar nada
no jogo.

```
light_wars_server/
├── server.js          servidor HTTP (jogo + /health) e WebSocket (/ws)
├── package.json
├── index.html         o jogo (Light Wars v2)
└── README.md
```

---

## 1. Testar na sua máquina

```bash
npm install
npm start
# abra http://localhost:8080
```

No PC a câmera funciona em `localhost`. No celular, `/localhost` não funciona — use
o deploy abaixo (ou a rede local com HTTPS).

---

## 2. Deploy no Render (recomendado, grátis)

O Render dá HTTPS de graça (`https://…`) e aceita WebSocket.

1. Crie uma conta em **render.com** (pode entrar com GitHub/Google).
2. Suba esta pasta num repositório do GitHub (pelo site do GitHub: *New repository* →
   *uploading an existing file* → arraste `server.js`, `package.json`,
   `package-lock.json`, `index.html`).
   *Não suba a pasta `node_modules`.*
3. No Render: **New +** → **Web Service** → escolha o repositório.
4. Preencha:
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: `Free`
5. **Create Web Service** e espere o log mostrar
   `LIGHT WARS room server ouvindo em http://0.0.0.0:...`
6. Abra a URL `https://seu-app.onrender.com` no Chrome do celular.
   O jogo, a câmera e as salas passam a funcionar no mesmo link:
   - `https://seu-app.onrender.com/` → o jogo
   - `https://seu-app.onrender.com/health` → deve responder
     `{"ok":true,"service":"light-wars-ar","transport":"websocket",...}`

> **Plano free do Render hiberna após ~15 min sem acesso.** O primeiro acesso depois
> disso demora 30–60 s para acordar. Se o jogo disser que o servidor não respondeu,
> recarregue a página (o próprio ato de abrir o site já acorda o servidor) e tente criar
> a sala de novo.

### Alternativa rápida: Replit

1. **replit.com** → *Create Repl* → **Node.js**.
2. Suba `server.js`, `package.json` e `index.html` (ícone de upload na aba *Files*).
3. No *Shell*: `npm install` e depois **Run**.
4. Use a URL do Webview (`https://….replit.dev`). Precisa deixar o Repl rodando.

---

## 3. Já tenho o jogo no Netlify — quero só as salas no Render

Dá para separar: o HTML fica no Netlify e o WebSocket vai para o Render. Para isso
o jogo precisa saber o endereço do servidor. Abra o `index.html` do Netlify e
coloque esta linha **antes** do `<script>` grande do jogo (logo antes de
`<script>` que começa com `(()=>{`):

```html
<script>window.LW_WS_URL='https://seu-app.onrender.com'</script>
```

O `/health` já responde com `Access-Control-Allow-Origin: *`, então funciona de
outro domínio.

---

## 4. Como o servidor conversa com o jogo

| Jogo envia | Servidor responde |
|---|---|
| `{action:'create', mode}` | `{type:'created', code, id, mode}` |
| `{action:'join', code}` | `{type:'joined', id, hostId, mode, code}` + avisa o anfitrião com `{type:'guestJoined', id}` |
| `{action:'to', target, data}` (anfitrião) | encaminha ao convidado como `{type:'hostMessage', data}` |
| `{action:'message', data}` (convidado) | encaminha ao anfitrião como `{type:'guestMessage', from, data}` |
| `{action:'kick', target}` (anfitrião) | fecha aquele convidado |
| `{action:'leave'}` (convidado) | avisa o anfitrião `{type:'guestLeft', id}` |
| `{action:'status', status}` (anfitrião) | marca lobby / playing / finished |

Extras que já estão no servidor:

- **Código de 6 caracteres** sem letras ambíguas (`I`, `O`, `0`, `1`).
- **Limite por modo**: 1v1 = 2, 2v2 = 4, 3v3 = 6, 4v4 = 8, FFA = 8 (o anfitrião conta).
- **Erros traduzidos** pelo próprio jogo: sala não encontrada, sala cheia, partida já
  começou, código inválido, aparelho já numa sala.
- **Anfitrião saiu** → todos os convidados recebem `roomClosed`.
- **Convidado caiu** → o anfitrião recebe `guestLeft` e atualiza o placar.
- **Ping a cada 25 s** para o proxy não derrubar a conexão parada.
- `GET /health` → status do serviço, número de salas, jogadores e uptime.

---

## 5. Se der problema

| Sintoma | Causa provável |
|---|---|
| "não respondeu em /health" | servidor dormindo (free tier) ou Start Command errado — abra `/health` no navegador |
| "Falha ao abrir o canal WSS" | acessou por `http://` em vez de `https://` |
| "sala não encontrada" | código digitado errado, ou o anfitrião já saiu |
| "sala cheia" | limite do modo atingido (1v1 só aceita 2 aparelhos) |
| câmera não abre | precisa HTTPS e permissão; testado no Chrome do Android |
| entrou mas não aparece o outro jogador | um dos lados está com a página aberta duas vezes (mesmo aparelho não entra duas vezes na mesma sala) |

---

Tudo é virtual: o jogo não dispara nada físico. A câmera só é usada para
**medir o movimento da imagem** (mira) e para **detectar a cor da camisa** do alvo.
