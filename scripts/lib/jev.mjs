/**
 * JEV（TypeSafe System One）客户端。
 *
 * 只走 Magpie 的 /v1/systemone：JEV 是决策模型，不持有对话，
 * 用 /v1/chat/completions 调它会失败。state 可以是字符串或 JSON 可序列化对象，
 * questions 的每个值必须是 choice / score / noul / box 之一。
 */

/**
 * @typedef {'choice' | 'score' | 'noul' | 'box'} JevQuestionType
 */

/**
 * @typedef {Object} JevQuestionSpec
 * @property {JevQuestionType} type
 * @property {string} instructions
 * @property {Record<string, string>} [criteria]
 */

/**
 * @typedef {Object} JevAnswer
 * @property {string} [choice]
 * @property {number} [confidence]
 * @property {Record<string, number>} [probabilities]
 * @property {number} [score]
 * @property {boolean | string} [noul]
 */

/**
 * @typedef {Object} AskJevOptions
 * @property {string} [model]
 * @property {number} [timeoutMs]
 */

/**
 * @typedef {Object} JevResponse
 * @property {string} [model]
 * @property {Record<string, JevAnswer>} [answers]
 * @property {Record<string, unknown>} [usage]
 * @property {string} model_requested
 * @property {number} latency_ms
 */

/**
 * @typedef {Object} JevHealthSummary
 * @property {string | undefined} model
 * @property {JevAnswer | undefined} answer
 * @property {number} latency_ms
 * @property {Record<string, unknown> | undefined} usage
 */

const MAGPIE_BASE = (process.env.MAGPIE_BASE_URL || 'http://127.0.0.1:3426/v1').replace(/\/+$/, '');
const MAGPIE_KEY = process.env.MAGPIE_API_KEY || 'magpie';

/**
 * 向 Magpie `/v1/systemone` 发送结构化单步决策请求。
 * @param {string | Record<string, unknown>} state
 * @param {Record<string, JevQuestionSpec>} questions
 * @param {AskJevOptions} [options]
 * @returns {Promise<JevResponse>}
 */
export async function askJev(state, questions, { model = 'jev-latest', timeoutMs = 20000 } = {}) {
  if (!questions || typeof questions !== 'object' || Object.keys(questions).length === 0) {
    throw new Error('JEV 请求必须至少包含一个 question 定义');
  }

  const started = performance.now();
  let res;
  try {
    res = await fetch(`${MAGPIE_BASE}/systemone`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${MAGPIE_KEY}`,
      },
      body: JSON.stringify({ model, state, questions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`连接 JEV 通道失败（${MAGPIE_BASE}/systemone）：${detail}`);
  }

  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`JEV 返回非 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`);
  }

  if (!res.ok || payload?.error) {
    const errObj = payload?.error;
    const message =
      (typeof errObj === 'object' && errObj !== null ? errObj.message : errObj) || text.slice(0, 300);
    throw new Error(`JEV HTTP ${res.status}：${message}`);
  }

  return {
    ...payload,
    model_requested: model,
    latency_ms: Number((performance.now() - started).toFixed(1)),
  };
}

/**
 * 用一条最小 Noul 请求确认 JEV 通道可用；不写入任何数据。
 * @param {AskJevOptions} [options]
 * @returns {Promise<JevHealthSummary>}
 */
export async function jevHealth(options = {}) {
  const result = await askJev(
    '健康检查。',
    {
      reachable: {
        type: 'noul',
        instructions: '这条请求是否被系统处理？',
      },
    },
    options,
  );
  return {
    model: result.model,
    answer: result.answers?.reachable,
    latency_ms: result.latency_ms,
    usage: result.usage,
  };
}
