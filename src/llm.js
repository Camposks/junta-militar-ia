// Única função que conversa com a LLM. O resto do app só chama chamarLLM().
//
// Diferenças em relação ao bootstrap:
//  1. Devolve { texto, uso, modelo } em vez de só o texto, para que o
//     servidor possa somar os tokens de cada conversa (controle de tokens).
//  2. Fallback de modelo: se o modelo principal falhar (limite do plano
//     gratuito, modelo fora do ar), tenta os modelos reserva do .env.
//  3. Modelos de raciocínio: o openrouter/free costuma sortear modelos que
//     "pensam" antes de responder. O pensamento também gasta tokens de saída;
//     com max_tokens pequeno, o modelo gasta tudo pensando e a resposta vem
//     vazia. Por isso pedimos raciocínio "low" e usamos limites maiores.
const URL = process.env.LLM_URL ?? "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER = URL.includes("openrouter.ai");
const MODELO = process.env.LLM_MODELO ?? "openrouter/free";
const CHAVE = process.env.OPENROUTER_API_KEY ?? "";
const RESERVAS = (process.env.LLM_MODELOS_RESERVA ?? "")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

export async function chamarLLM(mensagens, { temperatura = 0.7, maxTokens = 1500 } = {}) {
  const modelos = [MODELO, ...RESERVAS];
  let ultimoErro;

  for (const modelo of modelos) {
    try {
      return await chamarModelo(modelo, mensagens, temperatura, maxTokens);
    } catch (erro) {
      ultimoErro = erro;
      console.warn(`[llm] ${modelo} falhou: ${erro.message.slice(0, 120)}`);
    }
  }
  throw ultimoErro;
}

async function chamarModelo(modelo, mensagens, temperatura, maxTokens) {
  const r = await fetch(URL, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${CHAVE}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: modelo,
      messages: mensagens,
      temperature: temperatura,
      max_tokens: maxTokens,
      // Só a OpenRouter entende este campo: raciocínio curto e fora da resposta.
      // Modelos que não raciocinam simplesmente ignoram.
      ...(OPENROUTER && { reasoning: { effort: "low", exclude: true } }),
    }),
    signal: AbortSignal.timeout(60_000), // não deixa o usuário esperando para sempre
  });

  if (!r.ok) {
    throw new Error(`LLM respondeu ${r.status}: ${await r.text()}`);
  }

  const dados = await r.json();
  const escolha = dados.choices?.[0];
  const texto = escolha?.message?.content ?? "";
  if (!texto.trim()) {
    // finish_reason "length" = acabaram os tokens antes da resposta
    throw new Error(`resposta vazia (modelo ${dados.model ?? modelo}, motivo: ${escolha?.finish_reason ?? "?"})`);
  }
  // "length" com texto = a resposta foi CORTADA no meio. Melhor tentar outro
  // modelo do que mostrar meia frase (ou meio JSON) para o cidadão.
  if (escolha?.finish_reason === "length") {
    throw new Error(`resposta cortada por limite de tokens (modelo ${dados.model ?? modelo})`);
  }

  // Tokens = custo e tempo. Mostramos no terminal e devolvemos para a interface.
  const uso = {
    entrada: dados.usage?.prompt_tokens ?? 0,
    saida: dados.usage?.completion_tokens ?? 0,
  };
  console.log(`[tokens] entrada ${uso.entrada} | saída ${uso.saida} | modelo ${dados.model ?? modelo}`);

  return { texto, uso, modelo: dados.model ?? modelo };
}

// Estimativa simples de tokens sem chamar a API.
// Em português, 1 token fica perto de 3 a 4 caracteres (ver slide 10 da aula).
export function estimarTokens(texto) {
  return Math.ceil(String(texto).length / 3.5);
}
