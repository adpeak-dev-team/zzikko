import { randomUUID } from 'node:crypto';
import { execute, query, queryOne, withTransaction } from '../db/pool.js';
import { lowestByModel } from '../lib/sise/compare.js';
import { writeBlogDraft, type BlogWriteInput, type WriteRow } from '../lib/blog/write.js';
import { money, type BlogSkin } from '../lib/blog/skins.js';
import type { PhoneSpec, SiseRow, SiseSheet } from '../types.js';

const modelName = (row: SiseRow) => [row.model, row.storage].filter(Boolean).join(' ');
const modelKey = (row: SiseRow) => JSON.stringify([row.model, row.storage]);
/**
 * 표 칸에 찍히는 금액. **양식을 따른다.**
 *
 * ⚠️ 작업기는 이 글자를 **그대로 그린다**(`run_login.py` 의 `_draft_cards`). 그래서 여기가
 *    본문과 다른 모양으로 적으면, 올라간 글에서 본문은 "250,000원" 인데 바로 아래 표는
 *    "25만 원" 이 된다. 실제로 그렇게 나갔다.
 *
 * 양식이 없을 때(프로필을 안 고르고 틀만 볼 때)는 만원 단위로 적는다.
 */
const priceLabel = (price: number, skin?: BlogSkin) => {
  const text = skin ? money(skin, Math.abs(price)) : `${Math.abs(price)}만 원`;
  return price < 0 ? `페이백 ${text}` : text;
};
/**
 * 시세표가 적은 기종명과, 등록된 사양 이름을 맞춰보기 위한 정규화.
 *
 * 시세표는 매장이 쓰는 약칭(`S26` · `폴드8` · `아이폰17프맥`)이고 사양은 사람이 읽는
 * 정식 이름(`갤럭시 S26` · `갤럭시 Z 폴드8` · `아이폰 17 Pro Max`)이다. 글자만 털어서
 * 맞춰보면 **갤럭시가 하나도 안 맞는다** — 실측으로 18개 중 5개만 연결됐고, 그래서
 * 기종 문단이 사양을 못 쓴 채 "자료에 등록된 사양이 없어서" 라고 쓴 글이 나왔다.
 *
 * ⚠️ **사양 이름을 시세표 약칭으로 바꾸는 건 답이 아니다.** 그 이름은 비교 게시판과
 *    기종 페이지에 그대로 노출된다 — `아이폰17프맥` 이라고 적힌 페이지를 내보낼 수 없다.
 *    맞추는 일은 여기서만 한다.
 */
const MODEL_WORDS: [RegExp, string][] = [
  // 맥스를 먼저 바꾼다. `프로` 를 먼저 바꾸면 `프맥` 이 `pro맥` 으로 남는다
  [/프로맥스|프로맥|프맥/g, 'promax'],
  [/프로/g, 'pro'],
  [/듀오/g, 'duo'],
  [/에어/g, 'air'],
];

const normalizedModel = (value: string) => {
  let text = value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  for (const [pattern, word] of MODEL_WORDS) text = text.replace(pattern, word);
  // 브랜드 이름은 시세표엔 안 적고 사양 이름에만 붙는다 (`갤럭시 Z 폴드8` → `폴드8`)
  return text.replace(/^(갤럭시z|갤럭시|삼성|samsung|galaxy)/, '');
};

export function listSources() {
  return query<{ id: number; region: string; datedOn: string }>(
    'SELECT id, region, dated_on AS datedOn FROM sise_sheets ORDER BY dated_on DESC, id DESC',
  );
}

/**
 * 대표로 내세울 기종 하나와 그 조건들을 고른다.
 *
 * 조건이 둘 이상 있는 기종을 먼저 찾는다 — 비교표가 한 줄이면 견줄 것이 없다.
 *
 * ⚠️ 표를 그리는 쪽(`buildDraft`)과 모델에게 자료를 넘기는 쪽(`writeDraft`)이
 *    **같은 기종**을 가리켜야 한다. 그래서 고르는 규칙은 여기 한 곳에만 둔다.
 */
function pickFeatured(sheet: SiseSheet) {
  const prices = lowestByModel(sheet.rows);
  const conditionsByModel = new Map<string, Map<string, SiseRow>>();
  for (const row of sheet.rows) {
    const key = modelKey(row);
    const conditions = conditionsByModel.get(key) ?? new Map<string, SiseRow>();
    const condition = JSON.stringify([row.carrier, row.joinType]);
    const previous = conditions.get(condition);
    if (!previous || row.price < previous.price) conditions.set(condition, row);
    conditionsByModel.set(key, conditions);
  }
  const featured = prices.find((row) => (conditionsByModel.get(modelKey(row))?.size ?? 0) > 1) ?? prices[0];
  const conditions = featured
    ? [...(conditionsByModel.get(modelKey(featured))?.values() ?? [])].sort((a, b) => a.price - b.price)
    : [];
  return { prices, featured, conditions };
}

/**
 * 기기 정보표에 넣을 사양 세 줄을 고른다. 등록된 게 없으면 빈 배열이다.
 *
 * ⚠️ 모델에게도 똑같은 줄을 넘긴다(`writeDraft`). 사양은 제조사 자료에 있는 것만
 *    쓰고, 비어 있으면 모델이 사양 숫자를 지어내지 않게 프롬프트에서 막는다.
 */
function pickSpec(featured: SiseRow | undefined, specs: PhoneSpec[]) {
  const spec = featured && specs.find((item) => normalizedModel(item.name) === normalizedModel(featured.model));
  const rows = spec
    ? ([['화면', spec.display], ['배터리', spec.battery], ['후면 카메라', spec.cameraMain], ['무게', spec.weight]] satisfies [string, string][])
        .filter(([, value]) => value.trim()).slice(0, 3)
    : [];
  return { name: featured ? modelName(featured) : '후보 기종', rows };
}

export function buildDraft(sheet: SiseSheet, specs: PhoneSpec[] = [], skin?: BlogSkin) {
  const { prices, featured, conditions } = pickFeatured(sheet);
  const label = (price: number) => priceLabel(price, skin);
  const source = `찍고 시세표 · ${sheet.datedOn}`;
  const priceColumns = ['기종 / 용량', '통신사', '가입 유형', '요금제', '할부원금'];
  const priceRows = prices.map((row) => [
    modelName(row), row.carrier, row.joinType, row.plan || '미기재', label(row.price),
  ]);
  const pageSize = Math.max(8, Math.ceil(priceRows.length / 4));
  const priceCards = [];
  for (let start = 0; start < priceRows.length; start += pageSize) {
    priceCards.push({
      title: `${sheet.region} 기종별 시세${priceRows.length > pageSize ? ` (${priceCards.length + 1})` : ''}`,
      source, columns: priceColumns, rows: priceRows.slice(start, start + pageSize),
    });
  }
  const first = conditions[0];
  const second = conditions[1];
  const conditionLabel = (row: SiseRow) => `${row.carrier} ${row.joinType} ${label(row.price)}`;
  const middle = first && second
    ? `${modelName(first)}의 가격을 조건별로 비교해봤어요. ${conditionLabel(first)}와 ${conditionLabel(second)} 조건은 ${first.price === second.price ? '표기 가격이 같아요' : `${label(second.price - first.price)} 차이예요`}. 월 요금이 다르면 실제 지출 순서도 달라질 수 있어요. 두 조건의 요금제와 유지 기간을 같은 기준으로 놓고 계산해보세요.`
    : first
      ? `${modelName(first)}는 이 시세표에 ${conditionLabel(first)} 조건이 있어요. 아래 표에서 적용 요금제를 확인하고, 다른 통신사나 가입 유형이 필요하면 매장에 같은 기종으로 문의해보세요.`
      : '';
  const { name: deviceName, rows: specRows } = pickSpec(featured, specs);
  const device = {
    text: specRows.length
      ? `${deviceName}에 대해 찍고에 등록된 기기 정보도 함께 정리했어요. ${specRows.map(([label, value]) => `${label}은 ${value.slice(0, 55)}`).join(', ')}예요. 화면과 무게는 매일 들고 다닐 때 체감이 크고, 사진이나 영상을 많이 남긴다면 같은 기종이라도 저장 용량까지 확인해보세요.`
      : `${deviceName}을 후보로 보고 있다면 용량부터 확인해보세요. 같은 모델도 저장 용량에 따라 시세가 달라지고, 사진이나 영상을 많이 남기면 현재 쓰는 휴대폰의 저장 공간 사용량이 기준이 돼요. 한 손으로 자주 쓴다면 화면 크기와 무게도 매장에서 직접 비교해보는 게 좋아요.`,
    card: {
      title: `${deviceName} 구매 전 확인`,
      source: specRows.length ? '찍고 휴대폰 기기 정보' : '기기 선택 체크리스트',
      columns: ['항목', '확인 내용'],
      rows: specRows.length ? specRows : [['저장 용량', '현재 기기의 저장 공간 사용량과 비교'], ['화면과 무게', '한 손 사용과 휴대성 확인'], ['배터리와 카메라', '평소 사용하는 기능 중심으로 비교']],
    },
  };
  const checklist = {
    text: '상담받을 때는 원하는 기종과 용량을 정한 뒤 할부원금, 요금제 유지 기간, 필수 부가서비스를 한 번에 물어보세요. 카드 실적이나 인터넷 결합을 전제로 한 가격이라면 그 조건을 빼도 같은 금액인지 확인하세요. 번호이동을 생각 중이라면 현재 통신사에서 위약금과 남은 단말 할부금도 따로 확인해두세요.',
    card: {
      title: '매장 상담에서 확인할 항목',
      source: '휴대폰 구매 체크리스트',
      columns: ['항목', '매장에 물어볼 내용'],
      rows: [['할부원금', '계약서에 적히는 단말기 금액'], ['요금제와 부가서비스', '월 비용과 필수 유지 기간'], ['추가 조건', '카드 실적·결합 적용 여부'], ['번호이동', '기존 약정 위약금 별도 확인']],
    },
  };
  return {
    title: `${sheet.region} 휴대폰 성지 시세 정리 (${sheet.datedOn})`,
    intro: `${sheet.region}에서 휴대폰을 바꿀 때 참고할 수 있도록 ${sheet.datedOn} 기준 찍고 시세표를 정리했어요. 아래 표에는 등록된 조건 중 기종·용량별로 가격이 가장 낮은 조건을 한 줄씩 골랐어요. 쓰고 있는 통신사를 그대로 유지할 계획이라면 가입 유형을 먼저 확인해보세요.`,
    middle,
    outro: '시세표는 방문 전에 후보를 좁히는 데 쓰면 편해요. 매장마다 받은 조건을 기종과 용량, 가입 유형, 유지 기간 순으로 적어두고 같은 조건끼리 비교해보세요. 실제 계약 전에는 안내받은 금액이 계약서의 할부원금과 일치하는지도 확인하세요.',
    card: priceCards[0],
    morePrices: priceCards.slice(1).map((card) => ({
      text: `다음 표에는 ${card.rows[0]?.[0] ?? '다음 기종'}부터 이어지는 조건을 모았어요. 같은 모델이라면 용량과 가입 유형을 함께 확인해보세요.`,
      card,
    })),
    comparison: {
      title: featured ? `${modelName(featured)} 가입 조건` : '가입 조건',
      source,
      columns: ['통신사', '가입 유형', '요금제', '할부원금'],
      rows: conditions.map((row) => [row.carrier, row.joinType, row.plan || '미기재', label(row.price)]),
    },
    details: [device, checklist],
    links: [] as { title: string; url: string }[],
    /**
     * 가격표마다 든 기종 — 모델에게 **어느 표에 무엇이 있는지** 알려 주는 데 쓴다.
     * 화면이나 작업기는 안 본다. 표를 나누는 규칙이 여기 하나뿐이어야 하므로 여기서 낸다.
     */
    priceTables: priceCards.map((card) => card.rows.map(([name]) => name ?? '')),
  };
}

type Payload = ReturnType<typeof buildDraft>;

const toWriteRow = (row: SiseRow): WriteRow => ({
  model: row.model, storage: row.storage, carrier: row.carrier,
  joinType: row.joinType, plan: row.plan, price: row.price,
});

/**
 * 같은 시세표로 **블로그마다 다른 원고**를 만든다.
 *
 * 표는 `buildDraft` 가 그린 걸 그대로 쓰고 **문단만** 그 블로그 양식으로 새로 쓴다
 * (말투·금액 표기·표를 섞는 차례). 한 지역 시세로 블로그 열다섯 개에 글을 올리는데
 * 문장이 같으면 네이버가 유사문서로 보고 전부 뒤로 민다 — 그림만 갈라 놔도 소용이 없다.
 *
 * ⚠️ **돈이 드는 길이다**(건당 4원쯤, Haiku). 어드민에서 초안을 볼 때 한 번만 부른다.
 *    대기열에 넣을 때(`POST /admin/blog/drafts`)는 사람이 고친 문장을 쓰므로 다시 부르지 않는다.
 *
 * ⚠️ 모델이 한 문단을 빼먹어도 초안이 비지 않게, 빈 자리는 틀 문장으로 메운다.
 *    빈 문단이 작성 대기열까지 가면 블로그에 그대로 올라간다.
 */
export async function writeDraft(
  sheet: SiseSheet,
  specs: PhoneSpec[],
  skin: BlogSkin,
  report: BlogWriteInput['report'],
) {
  // ⚠️ 양식을 같이 넘긴다 — 표 금액도 본문과 같은 모양으로 적혀야 한다
  const base = buildDraft(sheet, specs, skin);
  const { prices, featured, conditions } = pickFeatured(sheet);
  const written = await writeBlogDraft({
    region: sheet.region,
    datedOn: sheet.datedOn,
    skin,
    lowest: prices.map(toWriteRow),
    // 조건이 하나뿐이면 비교표가 한 줄이라 견줄 것이 없다
    featured:
      featured && conditions.length > 1
        ? { name: modelName(featured), conditions: conditions.map(toWriteRow) }
        : null,
    device: pickSpec(featured, specs),
    note: sheet.note,
    priceTables: base.priceTables,
    report,
  });
  return {
    ...base,
    title: written.title,
    intro: written.intro || base.intro,
    middle: written.comparison || base.middle,
    outro: written.outro || base.outro,
    morePrices: base.morePrices.map((item, index) => ({
      ...item,
      text: written.priceNotes[index] || item.text,
    })),
    details: base.details.map((item, index) => ({
      ...item,
      text: [written.device, written.checklist][index] || item.text,
    })),
    usage: written.usage,
    model: written.model,
  };
}

export async function enqueue(profileId: number, sheetId: number, draft: Payload) {
  const result = await execute(
    `INSERT INTO blog_drafts (profile_id, sheet_id, title, payload)
     SELECT id, ?, ?, ? FROM blog_profiles WHERE id = ? AND active = 1 AND pending_delete = 0`,
    [sheetId, draft.title, JSON.stringify(draft), profileId],
  );
  return result.affectedRows ? result.insertId : null;
}

export async function listDrafts(requestedPage: number) {
  const size = 20;
  const count = await queryOne<{ total: number }>('SELECT COUNT(*) AS total FROM blog_drafts');
  const total = Number(count?.total ?? 0);
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / size)));
  const items = await query(
    `SELECT d.id, p.name AS profile, d.title, d.status, d.created_at AS createdAt
       FROM blog_drafts d LEFT JOIN blog_profiles p ON p.id = d.profile_id
      ORDER BY d.id DESC LIMIT ? OFFSET ?`,
    [size, (page - 1) * size],
  );
  return { items, total, size, page };
}

export async function deleteDraft(id: number) {
  const result = await execute("DELETE FROM blog_drafts WHERE id = ? AND status <> 'writing'", [id]);
  return result.affectedRows > 0 || !(await queryOne('SELECT id FROM blog_drafts WHERE id = ?', [id]));
}

export function claim(profileId: number) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.query<import('mysql2').RowDataPacket[]>(
      `SELECT d.id, d.payload FROM blog_drafts d
         JOIN blog_profiles p ON p.id = d.profile_id
        WHERE d.profile_id = ? AND p.active = 1 AND p.pending_delete = 0
          AND (d.status = 'queued' OR (d.status = 'writing' AND d.claimed_at < NOW() - INTERVAL 30 MINUTE))
        ORDER BY d.id LIMIT 1 FOR UPDATE`,
      [profileId],
    );
    const row = rows[0];
    if (!row) return null;
    const token = randomUUID();
    await conn.execute(
      "UPDATE blog_drafts SET status = 'writing', claim_token = ?, claimed_at = NOW() WHERE id = ?",
      [token, row.id],
    );
    const draft = typeof row.payload === 'string' ? JSON.parse(row.payload) as Payload : row.payload as Payload;
    return { ...draft, id: row.id as number, token };
  });
}

export async function finish(id: number, token: string, ok: boolean) {
  const status = ok ? 'entered' : 'queued';
  const result = await execute(
    `UPDATE blog_drafts SET status = ?, claimed_at = NULL
      WHERE id = ? AND claim_token = ? AND status IN ('writing', ?)`,
    [status, id, token, status],
  );
  return result.affectedRows > 0;
}
