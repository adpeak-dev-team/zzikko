/**
 * 블로그 **양식(스킨)** 목록 — 작업기가 그림과 글을 어떤 모양으로 만들지 정한다.
 *
 * 블로그 하나는 자기 양식을 계속 쓴다. 한 블로그 안에서 생김새가 일정한 건 정상이고
 * (사람도 그렇게 쓴다), 위험한 건 **블로그 열다섯 개가 다 똑같아 보이는 것**이다.
 *
 * ⚠️ **진짜 생김새는 여기 없다.** 글꼴·색·배치는 작업기(`py/blog_writer/skins.py`)에
 *    있고, 여기 있는 건 **번호와 이름뿐**이다. 어드민에서 고르고 목록에서 보려는 것뿐이라
 *    서버가 CSS 를 알 이유가 없다.
 *
 * ⚠️ **번호를 바꾸거나 중간에 끼워 넣지 말 것.** `blog_profiles.skin` 에 번호가 적혀 있다.
 *    3번을 다른 모양으로 갈면 그 양식을 쓰던 블로그가 하루아침에 바뀐다.
 *    새 양식은 **뒤에 11번으로** 붙이고, 작업기 쪽 `skins.py` 와 번호·이름을 맞춘다.
 */
export interface BlogSkin {
  no: number;
  name: string;
  /** 글이 어떻게 생기는지 한 줄 — 어드민에서 고를 때 보라고 */
  note: string;
}

export const BLOG_SKINS: BlogSkin[] = [
  { no: 1, name: '박스 카드', note: '맑은 고딕 · 파랑 · 문단 3 사진 2 · 합니다체' },
  { no: 2, name: '좌우 분할', note: '나눔스퀘어 · 청록 · 문단 2 사진 3 · 해요체' },
  { no: 3, name: '상단 색 띠', note: 'Noto Sans · 남보라 · 문단 3 사진 2 · 합니다체' },
  { no: 4, name: '명조 미니멀', note: 'Noto Serif · 빨강 · 문단 4 사진 1 · 간결체' },
  { no: 5, name: '줄무늬', note: '돋움 · 주황 · 문단 2 사진 2 · 해요체' },
  { no: 6, name: '왼쪽 색 기둥', note: '굴림 · 하늘 · 문단 3 사진 3 · 합니다체' },
  { no: 7, name: '신문 제호', note: '바탕 · 먹색 · 문단 4 사진 2 · 간결체' },
  { no: 8, name: '어두운 카드', note: '맑은 고딕 Light · 검정 바탕 · 문단 2 사진 3 · 해요체' },
  { no: 9, name: '날짜 큰 숫자', note: '새굴림 · 보라 · 문단 3 사진 2 · 합니다체' },
  { no: 10, name: '원형 배지', note: 'HY헤드라인 · 자주 · 문단 2 사진 2 · 해요체' },
];

export const DEFAULT_SKIN = BLOG_SKINS[0]!.no;

export const skinName = (no: number): string =>
  BLOG_SKINS.find((skin) => skin.no === no)?.name ?? `양식 ${no}`;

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
