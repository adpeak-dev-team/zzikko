import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest, HttpError, notFound, parse } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { BLOG_SKINS, skinByNo, type BlogSkin } from '../lib/blog/skins.js';
import * as profiles from '../repositories/blogProfiles.js';
import * as drafts from '../repositories/blogDrafts.js';
import { findReportBySlug, getSheet } from '../repositories/sise.js';
import { regionSlug } from '../lib/sise/write.js';
import { aiReady, logUsage } from '../lib/anthropic.js';
import { listSpecs } from '../repositories/content.js';

/**
 * 블로그 작업 프로필 — 전부 운영진 전용.
 *
 * ⚠️ `/admin/blog/runner` 는 **계정 비밀번호와 프록시 비밀번호를 그대로 내려준다.**
 * 작업기(py)가 로그인을 대신해야 해서 어쩔 수 없다. 그래서 이 길은
 * 운영진 세션으로만 열리고, 어드민 화면은 절대 부르지 않는다(브라우저로 새면 안 된다).
 */
const idParam = z.object({ id: z.coerce.number().int().positive() });

const profileBase = {
  // 크롬 프로필 폴더 이름이 되므로 경로에 못 쓰는 글자는 막는다
  name: z
    .string()
    .trim()
    .min(1, '이름을 입력해주세요.')
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/, '영문·숫자와 . _ - 만 쓸 수 있어요 (폴더 이름이 됩니다).'),
  proxyHost: z.string().trim().max(120).default(''),
  proxyPort: z.coerce.number().int().min(1).max(65535).nullable().default(null),
  proxyUser: z.string().trim().max(100).default(''),
  userAgent: z.string().trim().max(255).default(''),
  note: z.string().trim().max(255).default(''),
  /** 이 프로필일 때 밖에서 보여야 할 IP. 비우면 작업기가 처음 성공했을 때 적어 넣는다 */
  expectedIp: z
    .string()
    .trim()
    .max(45)
    .regex(/^$|^[0-9a-fA-F.:]+$/, 'IP 주소만 넣어주세요.')
    .default(''),
  vpnLocation: z.string().trim().max(100).default(''),
  /** 양식 번호. 0 이면 가장 적게 쓰인 것을 서버가 골라 넣는다 */
  skin: z.coerce.number().int().min(0).max(99).default(0),
  active: z.boolean().default(true),
};

/**
 * 프록시는 주소와 포트가 같이 있어야 한다.
 *
 * ⚠️ 주소만 적고 포트를 비우면 브라우저가 그 주소를 프록시로 알고 접속하다 실패해
 * **아무 데도 못 간다.** 화면에서는 "IP 칸" 처럼 보여서, 자기 IP 를 적어 넣기 쉽다.
 */
const needsPort = <T extends { proxyHost: string; proxyPort: number | null }>(schema: z.ZodType<T>) =>
  schema.refine((v) => !v.proxyHost || v.proxyPort !== null, {
    path: ['proxyPort'],
    message: '프록시 주소를 적었으면 포트도 넣어주세요. (내 IP 로 그냥 나가려면 주소를 비웁니다)',
  });

const createSchema = needsPort(z.object({ ...profileBase, proxyPass: z.string().max(100).default('') }));
// 수정할 땐 비밀번호를 보낼 때만 바꾼다
const updateSchema = needsPort(z.object({ ...profileBase, proxyPass: z.string().max(100).optional() }));

export default async function blogRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireAdmin);

  /**
   * 표를 다시 그린다 — 대기열에 넣을 때 쓴다. 문단은 사람이 고친 걸 쓰므로 모델을 안 부른다.
   *
   * ⚠️ **양식을 꼭 넘겨야 한다.** 표 금액이 양식을 따르기 때문에, 빠뜨리면 사람이 읽은
   *    초안은 "250,000원" 인데 대기열에 들어가는 표는 "25만 원" 이 된다.
   */
  const draftSource = async (id: number, skin?: BlogSkin) => {
    const sheet = await getSheet(id);
    if (!sheet) throw notFound('시세표');
    if (!sheet.rows.length) throw badRequest('가격이 등록된 시세표를 선택해주세요.');
    return drafts.buildDraft(sheet, await listSpecs(), skin);
  };

  app.get('/admin/blog/draft-sources', async () => ({ items: await drafts.listSources() }));
  /**
   * 초안 보기 — **표는 코드가, 문단은 그 블로그 양식으로 모델이** 쓴다.
   *
   * ⚠️ **모델을 부르는 길이라 돈이 든다**(건당 4원쯤, Haiku). 화면에서 '초안 만들기' 를
   *    누를 때만 불린다. 대기열에 넣을 때(`POST /admin/blog/drafts`)는 사람이 고친
   *    문장을 쓰므로 `draftSource`(틀 문장)만 쓰고 모델을 다시 부르지 않는다.
   * ⚠️ 프로필을 안 고르거나 `ANTHROPIC_API_KEY` 가 없으면 **틀 문장으로** 돌려준다 —
   *    이 기능만 못 쓰고 화면은 그대로 뜬다.
   */
  app.get('/admin/blog/draft-sources/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const { profileId } = parse(
      z.object({ profileId: z.coerce.number().int().positive().optional() }),
      request.query,
    );

    const sheet = await getSheet(id);
    if (!sheet) throw notFound('시세표');
    if (!sheet.rows.length) throw badRequest('가격이 등록된 시세표를 선택해주세요.');
    const specs = await listSpecs();

    const profile = profileId ? await profiles.findProfile(profileId) : null;
    if (profileId && !profile) throw notFound('블로그 프로필');
    if (!profile || !aiReady()) {
      // 양식이 있으면 표 금액은 양식을 따른다 — 문단만 틀 문장이다
      const skin = profile ? skinByNo(profile.skin) : undefined;
      return { ...drafts.buildDraft(sheet, specs, skin), skin: profile?.skin ?? 0, written: false };
    }

    const skin = skinByNo(profile.skin);
    // 찍고에 이미 올린 그 지역 시세 글을 **재료로** 넘긴다(문장은 새로 쓰게 한다).
    // 시세 글은 지역당 하나라, 밀린 시세표로 뒤늦게 쓸 때는 이미 갈아끼워져 있어
    // 이 자료가 없을 수 있다 — 그래도 시세표만으로 원고는 나온다.
    const report = await findReportBySlug(regionSlug(sheet.region));
    const { usage, model, ...draft } = await drafts.writeDraft(
      sheet,
      specs,
      skin,
      report?.sections ?? null,
    );
    logUsage(app, `블로그 원고 · 양식 ${skin.no}`, model, usage);
    return { ...draft, skin: skin.no, written: true };
  });
  app.get('/admin/blog/drafts', async (request) => {
    const { page } = parse(z.object({ page: z.coerce.number().int().positive().default(1) }), request.query);
    return drafts.listDrafts(page);
  });
  app.delete('/admin/blog/drafts/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    if (!(await drafts.deleteDraft(id))) throw new HttpError(409, '입력 중인 원고는 삭제할 수 없습니다.');
    return { ok: true };
  });
  app.post('/admin/blog/drafts', async (request, reply) => {
    const paragraph = z.string().trim().min(1).max(2000);
    const { profileId, sheetId, title, intro, middle, outro, morePriceTexts, detailTexts, links } = parse(z.object({
      profileId: z.number().int().positive(),
      sheetId: z.number().int().positive(),
      title: z.string().trim().min(1).max(200),
      intro: z.string().trim().min(1).max(6000),
      middle: z.string().trim().min(1).max(6000).optional(),
      outro: z.string().trim().min(1).max(6000),
      morePriceTexts: z.array(paragraph).max(3).optional(),
      detailTexts: z.tuple([paragraph, paragraph]).optional(),
      links: z.array(z.object({
        title: z.string().trim().min(1).max(100),
        url: z.string().trim().max(2048).pipe(z.url({ protocol: /^https?$/ })).refine((value) => {
          const url = new URL(value);
          return !url.username && !url.password;
        }, '아이디나 비밀번호가 포함된 링크는 사용할 수 없습니다.'),
      })).max(10).default([]),
    }), request.body);
    const profile = await profiles.findProfile(profileId);
    if (!profile) throw notFound('블로그 프로필');
    const source = await draftSource(sheetId, skinByNo(profile.skin));
    if (morePriceTexts && morePriceTexts.length !== source.morePrices.length) {
      throw badRequest('시세표가 변경됐습니다. 초안을 다시 만들어주세요.');
    }
    const id = await drafts.enqueue(profileId, sheetId, {
      ...source, title, intro, middle: middle ?? source.middle, outro, links,
      morePrices: source.morePrices.map((item, i) => ({ ...item, text: morePriceTexts?.[i] ?? item.text })),
      details: source.details.map((item, i) => ({ ...item, text: detailTexts?.[i] ?? item.text })),
    });
    if (!id) throw badRequest('사용 중인 블로그 프로필을 선택해주세요.');
    return reply.code(201).send({ id });
  });
  app.post('/admin/blog/runner/drafts/claim', async (request) => {
    const { profileId } = parse(z.object({ profileId: z.number().int().positive() }), request.body);
    return { item: await drafts.claim(profileId) };
  });
  app.post('/admin/blog/runner/drafts/:id/result', async (request) => {
    const { id } = parse(idParam, request.params);
    const { token, ok } = parse(z.object({ token: z.uuid(), ok: z.boolean() }), request.body);
    if (!(await drafts.finish(id, token, ok))) throw badRequest('원고 작업 권한이 만료됐습니다.');
    return { ok: true };
  });

  // 양식 목록도 같이 준다 — 화면에 또 적어 두면 작업기와 어긋난다
  app.get('/admin/blog/profiles', async () => ({
    items: await profiles.listProfiles(),
    skins: BLOG_SKINS,
  }));

  app.post('/admin/blog/profiles', async (request, reply) => {
    const input = parse(createSchema, request.body);
    try {
      const id = await profiles.createProfile(input);
      return reply.code(201).send({ id });
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw badRequest('이미 있는 프로필 이름입니다.');
      throw error;
    }
  });

  app.patch('/admin/blog/profiles/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const row = await profiles.findProfile(id);
    if (!row) throw notFound('프로필');

    const input = parse(updateSchema, request.body);
    try {
      await profiles.updateProfile(id, row.name, input);
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw badRequest('이미 있는 프로필 이름입니다.');
      throw error;
    }
    return { ok: true };
  });

  app.delete('/admin/blog/profiles/:id', async (request) => {
    const { id } = parse(idParam, request.params);
    const row = await profiles.findProfile(id);
    if (!row) throw notFound('프로필');
    // 계정은 지우지 않는다 — 프로필만 떼어 낸다
    await profiles.deleteProfile(id, row.name);
    return { ok: true };
  });

  /* ── 작업기(py)가 쓰는 길 ── */

  /** 돌릴 프로필과 계정(비밀번호 포함). `?profile=prof-01` 로 하나만 받을 수도 있다 */
  app.get('/admin/blog/runner', async (request) => {
    const { profile } = parse(z.object({ profile: z.string().trim().max(100).optional() }), request.query);
    return { items: await profiles.runnerBundle(profile) };
  });

  /**
   * 고른 프로필들의 상태를 한 번에 바꾼다.
   * `active` 면 쓰기/쉬기, `pendingDelete` 면 **지우기 표시만** 한다(행은 작업기가 없앤다).
   */
  app.post('/admin/blog/profiles/bulk', async (request) => {
    const { ids, active, pendingDelete } = parse(
      z
        .object({
          ids: z.array(z.number().int().positive()).min(1).max(500),
          active: z.boolean().optional(),
          pendingDelete: z.literal(true).optional(),
        })
        .refine((v) => v.active !== undefined || v.pendingDelete, '바꿀 값을 보내주세요.'),
      request.body,
    );
    if (pendingDelete) return { updated: await profiles.markPendingDelete(ids) };
    return { updated: await profiles.setActiveMany(ids, active!) };
  });

  /** 작업기가 치울 목록. 폴더를 지운 뒤 `DELETE /admin/blog/profiles/:id` 로 마무리한다 */
  app.get('/admin/blog/pending-delete', async () => ({ items: await profiles.listPendingDelete() }));

  /** 고른 프로필들을 한 번에 지운다. 붙어 있던 계정은 남는다 */
  app.post('/admin/blog/profiles/bulk-delete', async (request) => {
    const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }), request.body);
    return { deleted: await profiles.deleteMany(ids) };
  });

  /**
   * 작업기가 브라우저에서 잰 IP 를 적어 둔다 (비어 있을 때만).
   * 손으로 적다 오타가 나면 그 프로필이 통째로 멈추기 때문이다.
   */
  app.post('/admin/blog/profiles/:id/ip', async (request) => {
    const { id } = parse(idParam, request.params);
    const row = await profiles.findProfile(id);
    if (!row) throw notFound('프로필');
    const { ip } = parse(z.object({ ip: z.string().trim().min(1).max(45) }), request.body);
    return { recorded: await profiles.recordIpIfEmpty(row.name, ip) };
  });

  /** 로그인 결과 보고. 실패하면 그 계정이 '쓸 수 없음'으로 내려간다 */
  app.post('/admin/blog/login-result', async (request) => {
    const input = parse(
      z.object({
        accountId: z.number().int().positive(),
        ok: z.boolean(),
        /** 통한 프로필 이름 — 보내면 프로필의 '마지막 성공'도 갱신한다 */
        profile: z.string().trim().max(100).optional(),
      }),
      request.body,
    );
    if (!(await profiles.reportLogin(input.accountId, input.ok))) throw notFound('계정');
    if (input.ok && input.profile) await profiles.markProfileOk(input.profile);
    return { ok: true };
  });
}
