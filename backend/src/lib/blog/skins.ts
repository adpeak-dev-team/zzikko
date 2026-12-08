/**
 * 블로그 **양식(스킨)** 목록 — 블로그 하나가 글과 그림을 어떤 모양으로 만들지 정한다.
 *
 * 블로그 하나는 자기 양식을 계속 쓴다. 한 블로그 안에서 생김새가 일정한 건 정상이고
 * (사람도 그렇게 쓴다), 위험한 건 **블로그 열다섯 개가 다 똑같아 보이는 것**이다.
 *
 * 한 양식이 정하는 것이 둘로 갈려 있다. **각자 그리는 쪽이 들고 있는다:**
 *
 *   - **글**(여기): 섞는 차례 · 말투 · 숫자 적는 법 — 원고를 만드는 건 서버다
 *   - **그림**(`py/blog_writer/skins.py`): 글꼴 · 색 · 폭 · 배치 — 그림을 뽑는 건 작업기다
 *
 * 양쪽이 주고받는 건 **번호 하나뿐**이다(`blog_profiles.skin`). 그래서 서버가 CSS 를,
 * 작업기가 말투를 알 이유가 없다.
 *
 * ⚠️ **`num` 만은 양쪽에 다 있다.** 글에 적는 금액(여기)과 표에 찍히는 금액
 *    (`skins.py` 의 `Skin.money`)이 같은 모양이어야 한다. 한쪽만 고치면 본문은
 *    "25만원", 바로 아래 표는 "250,000원" 이 된다. **번호별로 값을 맞춰 둘 것.**
 *
 * ⚠️ **번호를 바꾸거나 중간에 끼워 넣지 말 것.** `blog_profiles.skin` 에 번호가 적혀 있다.
 *    3번을 다른 모양으로 갈면 그 양식을 쓰던 블로그가 하루아침에 바뀐다.
 *    새 양식은 **뒤에 11번으로** 붙이고, 작업기 쪽 `skins.py` 와 번호·이름을 맞춘다.
 */

/** 글 끝맺음. 모델에게 그대로 지시한다. */
export type BlogTone = '합니다체' | '해요체' | '간결체';

/** 금액 적는 법. 시세는 만원 단위로 들어온다 (25 → 아래 보기). */
export type BlogMoney =
  | '만원' // 25만원
  | '원'   // 250,000원
  | '띄';  // 25만 원

export interface BlogSkin {
  no: number;
  name: string;
  /** 어드민에서 고를 때 보라고 — 한 줄 요약 */
  note: string;
  /**
   * 글과 사진을 섞는 차례. `글`·`사진` 을 `·` 로 이어 적는다.
   *
   * 모델에게 "이 블로그는 그림을 여기에 둔다" 고 알려 주는 것이 지금의 용도다 —
   * 그러면 글이 표를 가리키는 방식도 달라진다("아래 표" · "위에 올린 표").
   */
  order: string;
  tone: BlogTone;
  num: BlogMoney;
}

export const BLOG_SKINS: BlogSkin[] = [
  { no: 1, name: '박스 카드', note: '맑은 고딕 · 파랑 · 문단 3 사진 2 · 합니다체',
    order: '글·사진·글·사진·글', tone: '합니다체', num: '만원' },
  { no: 2, name: '좌우 분할', note: '나눔스퀘어 · 청록 · 문단 2 사진 3 · 해요체',
    order: '사진·글·사진·글·사진', tone: '해요체', num: '원' },
  { no: 3, name: '상단 색 띠', note: 'Noto Sans · 남보라 · 문단 3 사진 2 · 합니다체',
    order: '사진·글·사진·글·글', tone: '합니다체', num: '만원' },
  { no: 4, name: '명조 미니멀', note: 'Noto Serif · 빨강 · 문단 4 사진 1 · 간결체',
    order: '글·글·사진·글·글', tone: '간결체', num: '만원' },
  { no: 5, name: '줄무늬', note: '돋움 · 주황 · 문단 2 사진 2 · 해요체',
    order: '글·사진·글·사진', tone: '해요체', num: '원' },
  { no: 6, name: '왼쪽 색 기둥', note: '굴림 · 하늘 · 문단 3 사진 3 · 합니다체',
    order: '글·사진·글·사진·글·사진', tone: '합니다체', num: '띄' },
  { no: 7, name: '신문 제호', note: '바탕 · 먹색 · 문단 4 사진 2 · 간결체',
    order: '글·글·사진·글·사진', tone: '간결체', num: '만원' },
  { no: 8, name: '어두운 카드', note: '맑은 고딕 Light · 검정 바탕 · 문단 2 사진 3 · 해요체',
    order: '사진·글·사진·사진·글', tone: '해요체', num: '원' },
  { no: 9, name: '날짜 큰 숫자', note: '새굴림 · 보라 · 문단 3 사진 2 · 합니다체',
    order: '사진·글·글·사진·글', tone: '합니다체', num: '띄' },
  { no: 10, name: '원형 배지', note: 'HY헤드라인 · 자주 · 문단 2 사진 2 · 해요체',
    order: '사진·글·사진·글', tone: '해요체', num: '만원' },
];

export const DEFAULT_SKIN = BLOG_SKINS[0]!.no;

/** 모르는 번호면 1번. 양식이 없다고 원고를 못 만드는 건 말이 안 된다. */
export const skinByNo = (no: number): BlogSkin =>
  BLOG_SKINS.find((skin) => skin.no === no) ?? BLOG_SKINS[0]!;

export const skinName = (no: number): string => skinByNo(no).name;

/**
 * 금액을 그 양식의 방식으로 적는다. **만원 단위로 받는다** (시세표와 같은 단위).
 *
 * ⚠️ 작업기 `skins.py` 의 `Skin.money` 와 같은 결과를 내야 한다.
 */
export function money(skin: BlogSkin, value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (skin.num === '원') return `${Math.round(value * 10000).toLocaleString('ko-KR')}원`;
  const text = Number.isInteger(value) ? value.toLocaleString('ko-KR') : value.toFixed(1);
  return skin.num === '띄' ? `${text}만 원` : `${text}만원`;
}

/**
 * 새 프로필에 넣을 양식을 고른다 — **이미 쓰는 것 중 가장 적게 쓰인 것.**
 *
 * 이름 해시로 고르면 쏠린다(9개를 돌려 봤더니 한 양식은 3개, 어떤 양식은 0개였다).
 * 개수를 세서 고르면 15개까지 가도 최대 2개까지만 겹친다.
 *
 * ⚠️ **돌릴 때마다 다시 계산하면 안 된다.** 프로필 하나를 지우면 뒤가 밀려서,
 *    어제까지 7번이던 블로그가 오늘 6번이 된다. 그래서 만들 때 한 번 뽑아 **DB 에 적어 두고**
 *    그 뒤로는 적힌 걸 쓴다.
 */
export function pickSkin(inUse: number[]): number {
  const count = new Map<number, number>(BLOG_SKINS.map((skin) => [skin.no, 0]));
  for (const no of inUse) {
    if (count.has(no)) count.set(no, (count.get(no) ?? 0) + 1);
  }
  let best = DEFAULT_SKIN;
  let least = Number.POSITIVE_INFINITY;
  for (const [no, used] of count) {
    if (used < least) {
      least = used;
      best = no;
    }
  }
  return best;
}
