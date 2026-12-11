/**
 * 블로그 원고의 **문단을 쓴다.** 표는 쓰지 않는다.
 *
 * 왜 블로그마다 글을 새로 쓰는가 —
 * 한 지역 시세로 블로그 열다섯 개에 글을 올리는데, 문장이 같으면 네이버가 유사문서로
 * 보고 **전부** 뒤로 민다. 그림만 양식별로 갈라 놓아도 글이 같으면 소용이 없다.
 * 그래서 양식(`skins.ts`)의 말투·금액 표기·차례를 모델에 넣어 블로그마다 다르게 쓴다.
 *
 * ⚠️ **숫자는 코드가 계산해 넣어 준다.** 시세 리포트(`lib/sise/write.ts`)와 같은 이유다 —
 *    가격을 모델에게 맡기면 환각으로 틀어지고, 시세 글에서 그건 오타가 아니라 사고다.
 *    표도 코드가 그린다(`repositories/blogDrafts.ts`). 모델은 해설만 쓴다.
 *
 * ⚠️ **찍고에 올린 시세 리포트는 재료로만 쓴다.** 그 글은 이미 zzikko.co.kr 에 공개돼
 *    있어서, 문장을 그대로 블로그에 옮기면 **우리 사이트와 유사문서**가 된다.
 *    프롬프트에 "사실만 쓰고 문장은 새로 써라" 고 박아 두었다.
 */
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod';
import { WRITE_MODEL, anthropic, type Usage } from '../anthropic.js';
import { badRequest } from '../http.js';
import { money, type BlogSkin } from './skins.js';

/** 모델이 보는 한 줄 — 기종 하나의 조건 하나 */
export interface WriteRow {
  model: string;
  storage: string;
  carrier: string;
  joinType: string;
  plan: string;
  /** 만원 단위. 음수는 페이백 */
  price: number;
}

export interface BlogWriteInput {
  region: string;
  datedOn: string;
  skin: BlogSkin;
  /** 기종·용량별 최저가 한 줄씩 — 대표 시세표에 들어가는 것과 같은 자료 */
  lowest: WriteRow[];
  /** 대표 기종 하나를 조건별로 늘어놓은 것. 비교표에 들어간다 */
  featured: { name: string; conditions: WriteRow[] } | null;
  /** 찍고에 등록된 기기 정보 (없으면 빈 배열) */
  device: { name: string; rows: [string, string][] };
  /** 시세표에 적힌 조건 (부가서비스·요금제 등) */
  note: string;
  /**
   * 가격표 한 장에 든 기종 이름들 — **장수와 순서까지 그대로.**
   * `[0]` 은 intro 뒤에 오는 첫 표고, 그 다음부터가 `priceNotes` 가 소개하는 표다.
   *
   * ⚠️ 장수만 넘기면 모델이 어느 기종이 어느 표에 있는지 몰라서 **엉뚱한 표를
   *    가리킨다.** 실제로 첫 표에 있는 기종을 "두 번째 표" 라고 쓴 글이 나왔다.
   */
  priceTables: string[][];
  /**
   * 찍고에 이미 올린 그 지역 시세 리포트. **재료**다.
   * 없으면 null — 밀린 시세표로 뒤늦게 쓸 때는 리포트가 이미 갈아끼워져 있다.
   */
  report: { lead: string; blocks: { heading: string; body: string }[]; closing: string } | null;
}

const paragraph = z.string();

const DraftSchema = z.object({
  title: z
    .string()
    .describe('검색에 걸릴 블로그 글 제목. 지역과 날짜를 넣는다. 40자 안쪽.'),
  intro: paragraph.describe('첫 문단. 어느 지역 어느 날 시세인지, 무엇을 정리했는지. 3~5문장.'),
  priceNotes: z
    .array(paragraph)
    .describe('이어지는 시세표마다 하나씩, 그 표 **바로 앞**에 붙는 문단. 바로 뒤에 올 표에 어떤 기종이 모여 있는지. 각 2~4문장.'),
  comparison: paragraph.describe(
    '대표 기종 하나를 조건별로 견주는 문단. 통신사·가입유형에 따라 얼마나 차이 나는지. 3~5문장.',
  ),
  device: paragraph.describe('기종을 고를 때 확인할 것. 주어진 기기 정보가 있으면 그것만 쓴다. 3~5문장.'),
  checklist: paragraph.describe('매장에서 상담할 때 물어볼 것. 할부원금·요금제·부가서비스 중심. 3~5문장.'),
  outro: paragraph.describe('마무리 문단. 시세표를 어떻게 쓰면 되는지. 2~4문장.'),
});

export interface BlogDraftText {
  title: string;
  intro: string;
  priceNotes: string[];
  comparison: string;
  device: string;
  checklist: string;
  outro: string;
}

export async function writeBlogDraft(
  input: BlogWriteInput,
): Promise<BlogDraftText & { usage: Usage; model: string }> {
  const client = anthropic();
  if (!client) throw badRequest('ANTHROPIC_API_KEY 가 없어 원고를 쓸 수 없습니다.');

  const response = await client.messages.parse({
    model: WRITE_MODEL,
    max_tokens: 8000,
    output_config: { format: zodOutputFormat(DraftSchema) },
    messages: [{ role: 'user', content: buildPrompt(input) }],
  });

  if (response.stop_reason === 'refusal') throw badRequest('이 내용으로는 원고를 쓸 수 없습니다.');

  const parsed = response.parsed_output;
  if (!parsed) throw badRequest('원고를 쓰지 못했습니다. 다시 시도해주세요.');

  return {
    // 제목이 비면 기본 제목으로 — 빈 제목이 대기열에 들어가는 것보단 낫다
    title: parsed.title.trim().slice(0, 200) || defaultTitle(input),
    intro: parsed.intro.trim(),
    // 표 수와 문단 수가 어긋나면 화면이 깨진다. 모자라면 비워서라도 길이를 맞춘다
    priceNotes: Array.from({ length: Math.max(0, input.priceTables.length - 1) }, (_, i) => (parsed.priceNotes[i] ?? '').trim()),
    comparison: parsed.comparison.trim(),
    device: parsed.device.trim(),
    checklist: parsed.checklist.trim(),
    outro: parsed.outro.trim(),
    usage: response.usage,
    model: WRITE_MODEL,
  };
}

export function defaultTitle({ region, datedOn }: { region: string; datedOn: string }) {
  const [, month, day] = datedOn.split('-');
  return `${region} 휴대폰 성지 시세 정리 (${Number(month)}월 ${Number(day)}일 기준)`;
}

/** 양식별 말투를 모델이 알아듣게 풀어 적는다 */
const TONE: Record<BlogSkin['tone'], string> = {
  합니다체: '"~입니다 / ~합니다" 로 끝맺는다. 공손하고 차분하게.',
  해요체: '"~이에요 / ~해요" 로 끝맺는다. 말을 걸듯 부드럽게.',
  간결체:
    '"~다" 로 끝맺는 평서체로 짧게 쓴다. 독자에게 반말을 하는 게 아니라, 신문 기사처럼 담백하게 적는 것이다.',
};

const name = (row: WriteRow) => [row.model, row.storage].filter(Boolean).join(' ');

function buildPrompt(input: BlogWriteInput): string {
  const { region, datedOn, skin, lowest, featured, device, note, priceTables, report } = input;
  const won = (value: number) => (value < 0 ? `페이백 ${money(skin, -value)}` : money(skin, value));
  const lines: string[] = [];

  lines.push(
    '너는 휴대폰 시세를 정리해 올리는 네이버 블로그를 운영한다.',
    `아래 자료로 **${region} ${datedOn} 시세** 글의 문단들을 쓴다.`,
    '',
    '# 이 블로그의 글버릇',
    `- 말투: ${TONE[skin.tone]}`,
    `- 금액: ${won(25)} · ${won(-12)} 처럼 적는다. 이 표기에서 벗어나지 마라.`,
    '',
    '# 반드시 지킬 것',
    '1. **숫자는 아래 자료에 있는 것만 쓴다.** 없는 가격·사양·날짜를 지어내지 마라.',
    '2. 표는 코드가 그려 붙인다. 문단 안에 표나 목록을 만들지 마라 — 줄글로만 쓴다.',
    '3. 링크를 쓰지 마라. 주소는 코드가 넣는다.',
    '4. 매장 이름·주소·연락처를 쓰지 마라. 우리가 가진 자료가 아니다.',
    '5. 일반 매장이 얼마라는 숫자를 쓰지 마라. 비교할 자료가 없다.',
    '6. "제가 조사한 바로는", "원문에 따르면" 같은 말을 쓰지 마라.',
    '7. 할인 조건(요금제·부가서비스·유지 기간)을 빼놓고 가격만 말하지 마라.',
    '8. **우리 쪽 사정을 글에 쓰지 마라.** 무엇이 등록돼 있고 없는지, 표가 몇 장인지, 자료를',
    '   어디서 받았는지는 읽는 사람이 알 수도 없고 알 필요도 없다. 모르는 건 그냥 빼고 쓴다.',
  );

  // 모델이 "두 번째 표" 라고 쓰면 그 말이 맞는지는 **배치가 결정한다.** 장수만 알려 주면
  // 첫 표에 있는 기종을 두 번째 표라고 쓴다(실제로 그런 글이 나왔다). 그래서 어느 표에
  // 무엇이 들었는지 다 적어 주고, 번호로 가리키는 것 자체를 막는다.
  lines.push('', '# 표가 놓이는 자리', `가격표는 모두 ${priceTables.length}장이고, 글과 번갈아 놓인다.`);
  priceTables.forEach((models, index) => {
    if (index === 0) {
      lines.push(`- intro 문단 → 표 1 (${models.length}개: ${models.join(', ')})`);
      return;
    }
    lines.push(`- priceNotes 중 ${index}번째 문단 → 표 ${index + 1} (${models.length}개: ${models.join(', ')})`);
  });
  lines.push(
    '',
    '⚠️ **표를 번호로 가리키지 마라.** "첫 번째 표" · "두 번째 표" 같은 말을 쓰지 마라.',
    '   문단은 자기 바로 뒤에 올 표만 "아래 표" 로 가리킨다.',
    '⚠️ **한 문단에서는 그 문단 바로 뒤 표에 든 기종만 들어라.** 다른 표의 기종을 끌어오면',
    '   읽는 사람이 옆에 붙은 표에서 그 기종을 못 찾는다.',
    '⚠️ 표가 몇 장인지도 글에 쓰지 마라. 장수는 자료가 늘면 바뀐다.',
  );

  lines.push('', `# ${region} ${datedOn} 기종별 최저가`);
  for (const row of lowest) {
    lines.push(`- ${name(row)}: ${row.carrier} ${row.joinType} ${won(row.price)} (요금제 ${row.plan || '미기재'})`);
  }

  const payback = lowest.filter((row) => row.price < 0);
  const paid = lowest.filter((row) => row.price >= 0).sort((a, b) => a.price - b.price);
  if (payback.length) {
    lines.push('', `페이백으로 나온 기종 ${payback.length}개: ${payback.map((row) => name(row)).join(', ')}`);
  }
  if (paid.length > 1) {
    const cheap = paid[0]!;
    const dear = paid[paid.length - 1]!;
    lines.push(`할부원금이 붙는 기종은 ${name(cheap)}(${won(cheap.price)})부터 ${name(dear)}(${won(dear.price)})까지다.`);
  }

  if (featured?.conditions.length) {
    lines.push('', `# 비교표에 들어가는 기종 — ${featured.name}`, '이 기종을 조건별로 견주는 문단(comparison)을 쓴다.');
    for (const row of featured.conditions) {
      lines.push(`- ${row.carrier} ${row.joinType} (요금제 ${row.plan || '미기재'}): ${won(row.price)}`);
    }
  }

  if (device.rows.length) {
    lines.push('', `# 찍고에 등록된 기기 정보 — ${device.name}`);
    for (const [label, value] of device.rows) lines.push(`- ${label}: ${value}`);
  } else {
    lines.push(
      '',
      '# 기기 정보',
      '등록된 사양이 없다. device 문단은 **사양 숫자를 쓰지 말고** 용량·크기·무게를 어떻게 따져 보면 되는지만 쓴다.',
      '⚠️ **사양이 없다는 말을 글에 쓰지 마라.** "자료에 등록된 사양이 없어서" 같은 문장은',
      '   읽는 사람에게 아무 뜻이 없다. 그냥 고를 때 볼 것만 적고 넘어가라.',
    );
  }

  if (note) lines.push('', '# 시세표에 적힌 조건', note);

  if (report) {
    lines.push(
      '',
      '# 찍고에 이미 올린 그 지역 시세 글 (재료)',
      '⚠️ 이 글은 **zzikko.co.kr 에 이미 공개돼 있다.** 문장을 그대로 가져오면 같은 글이 두 군데',
      '   있는 것이 되어 검색에서 둘 다 밀린다. **어떤 점이 눈에 띄는지만 참고하고, 문장은 새로 써라.**',
      '   표현·문단 구성·예로 든 기종 순서까지 다르게 가는 편이 좋다.',
      '',
      report.lead,
    );
    for (const block of report.blocks) lines.push('', `## ${block.heading}`, block.body);
    if (report.closing) lines.push('', report.closing);
  }

  lines.push(
    '',
    '# 쓸 문단',
    '- title: 글 제목',
    '- intro: 첫 문단',
    priceTables.length > 1
      ? `- priceNotes: 표 2~${priceTables.length} 앞에 하나씩 붙는 문단 ${priceTables.length - 1}개`
      : '- priceNotes: 빈 배열 (표가 한 장뿐이다)',
    '- comparison: 대표 기종 조건 비교',
    '- device: 기종 고를 때 확인할 것',
    '- checklist: 매장 상담에서 물어볼 것',
    '- outro: 마무리',
  );

  return lines.join('\n');
}
