// Servidor HTTP sem dependências: só módulos do próprio Node.
import http from "node:http";
import { readFile } from "node:fs/promises";
import { classificar } from "./src/triagem.js";
import { responder, reiniciar, ultimaPergunta } from "./src/resposta.js";
import { precisaProtocolo, abrirProtocolo, listarProtocolos } from "./src/protocolos.js";

const PORTA = process.env.PORTA ?? 3000;
const LIMITE_TEXTO = 800; // caracteres: texto grande = muitos tokens
const ORCAMENTO_SESSAO = Number(process.env.ORCAMENTO_SESSAO ?? 50000);

if (!process.env.OPENROUTER_API_KEY && !process.env.LLM_URL?.includes("localhost")) {
  console.warn("Aviso: OPENROUTER_API_KEY não definida. Copie .env.example para .env.");
}

const pagina = await readFile(new URL("./public/index.html", import.meta.url));

// MELHORIA 3: orçamento de tokens por sessão.
// Somamos os tokens reais (campo usage da API) de cada conversa. Quando passa do
// orçamento, o servidor para de chamar a LLM para aquela sessão.
const gastos = new Map();          // sessao -> { entrada, saida }
const protocolosDaSessao = new Map(); // sessao -> protocolo (1 por conversa)

function somarUso(sessao, ...usos) {
  const g = gastos.get(sessao) ?? { entrada: 0, saida: 0 };
  for (const u of usos) {
    g.entrada += u.entrada;
    g.saida += u.saida;
  }
  gastos.set(sessao, g);
  return g;
}

const servidor = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(pagina);
  }

  if (req.method === "POST" && req.url === "/api/mensagem") {
    try {
      const { sessao, texto } = JSON.parse(await lerCorpo(req));
      if (!sessao || !texto?.trim()) {
        return enviarJSON(res, 400, { erro: "Envie sessao e texto." });
      }
      if (texto.length > LIMITE_TEXTO) {
        return enviarJSON(res, 400, { erro: `Mensagem acima de ${LIMITE_TEXTO} caracteres. Resuma, por favor.` });
      }

      const gasto = gastos.get(sessao) ?? { entrada: 0, saida: 0 };
      if (gasto.entrada + gasto.saida >= ORCAMENTO_SESSAO) {
        return enviarJSON(res, 429, {
          erro: "Esta conversa atingiu o limite de tokens. Clique em \"Nova conversa\" para recomeçar.",
          tokens: { ...gasto, orcamento: ORCAMENTO_SESSAO },
        });
      }

      const contexto = ultimaPergunta(sessao);                                   // memória na triagem
      const { triagem, uso: usoTriagem } = await classificar(texto, contexto);  // etapa 1
      const r = await responder(sessao, texto, triagem);                        // etapa 2
      const total = somarUso(sessao, usoTriagem, r.uso);

      // Etapa 3 (nova): encaminhar para um atendente humano, se for o caso
      // Um protocolo por conversa. protocoloNovo = aberto AGORA, nesta mensagem:
      // só nesse caso a interface mostra o aviso dentro da resposta.
      let protocolo = protocolosDaSessao.get(sessao) ?? null;
      let protocoloNovo = false;
      if (!protocolo && precisaProtocolo(triagem, r.encaminhar)) {
        protocolo = await abrirProtocolo(sessao, texto, triagem);
        protocolosDaSessao.set(sessao, protocolo);
        protocoloNovo = true;
        console.log(`[protocolo] ${protocolo.numero} aberto`);
      }

      console.log(`[mensagem] ${triagem.servico}/${triagem.urgencia}: ${triagem.resumo}`);

      return enviarJSON(res, 200, {
        triagem,
        resposta: r.resposta,
        fontes: r.fontes,
        protocolo,
        protocoloNovo,
        tokens: {
          mensagem: {
            entrada: usoTriagem.entrada + r.uso.entrada,
            saida: usoTriagem.saida + r.uso.saida,
          },
          sessao: { ...total, orcamento: ORCAMENTO_SESSAO },
        },
      });
    } catch (erro) {
      console.error(erro.message);
      return enviarJSON(res, 502, { erro: "Não consegui falar com a LLM agora. Tente de novo em instantes." });
    }
  }

  if (req.method === "POST" && req.url === "/api/reiniciar") {
    const { sessao } = JSON.parse((await lerCorpo(req)) || "{}");
    reiniciar(sessao);
    gastos.delete(sessao);
    protocolosDaSessao.delete(sessao);
    return enviarJSON(res, 200, { ok: true });
  }

  // Painel simples para o atendente humano ver os protocolos abertos
  if (req.method === "GET" && req.url === "/api/protocolos") {
    return enviarJSON(res, 200, await listarProtocolos());
  }

  res.writeHead(404).end();
});

servidor.listen(PORTA, () => {
  console.log(`Junta Militar IA rodando em http://localhost:${PORTA}`);
});

function lerCorpo(req) {
  return new Promise((ok, falha) => {
    let corpo = "";
    req.on("data", (parte) => (corpo += parte));
    req.on("end", () => ok(corpo));
    req.on("error", falha);
  });
}

function enviarJSON(res, status, objeto) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(objeto));
}
