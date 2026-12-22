import { beforeAll, describe, expect, it } from 'vitest';
import { bloodTerm, makeKinship, relationship } from '../../src/model/kinship.ts';
import { birth, build, pushkin, wedding } from './build.ts';
import type { Built, PersonSpec } from './build.ts';

const M = { sex: 1 as const }, W = { sex: 2 as const };
/** Three generations around `me`, with in-laws, half, step and adopted relatives. */
const people: Record<string, PersonSpec> = {
  me: M, wife: W, son: M, dau: W, sonWife: W, dauHusband: M, sonWifeDad: M, sonWifeMum: W, grandson: M, ggdau: W,
  dad: M, mum: W, bro: M, sis: W, broWife: W, sisHusband: M, nephew: M, niece2: W, twin: M,
  gdad: M, gmum: W, ggdad: M, gggmum: W, g4: M, uncle: M, auntX: W, uncleWife: W, cousin: M, cousinDau: W, cousinWife: W, guncle: M, gson: M, second: W,
  stepmum: W, stepbro: M, halfPat: W, mumEx: M, halfMat: M, stepdad: M,
  wifeDad: M, wifeMum: W, wifeBro: M, wifeSis: W, wifeSisHusband: M, wifeSon: M, wifeEx: M,
  adopted: W, lover: W, loveChild: M, loverDad: M, stranger: M, unknown: {},
};
let f: Built;
beforeAll(async () => {
  f = await build(people, [
    birth('g4', null, null), birth('gggmum', 'g4', null), birth('ggdad', null, 'gggmum'), birth('gdad', 'ggdad', null), birth('guncle', 'ggdad', null), birth('gson', 'guncle', null), birth('second', 'gson', null),
    wedding('gdad', 'gmum'), birth('dad', 'gdad', 'gmum'), birth('uncle', 'gdad', 'gmum'), birth('auntX', 'gdad', 'gmum'), wedding('uncle', 'uncleWife'), birth('cousin', 'uncle', 'uncleWife'),
    wedding('cousin', 'cousinWife'), birth('cousinDau', 'cousin', 'cousinWife'),
    wedding('dad', 'mum'), birth('me', 'dad', 'mum', '1880-05-01'), birth('twin', 'dad', 'mum', '1880-05-01'), birth('bro', 'dad', 'mum', '1882-05-01'), birth('sis', 'dad', 'mum'),
    wedding('bro', 'broWife'), wedding('sisHusband', 'sis'), birth('nephew', 'bro', 'broWife'), birth('niece2', 'nephew', null),
    wedding('dad', 'stepmum'), birth('halfPat', 'dad', 'stepmum'), birth('stepbro', null, 'stepmum'), birth('halfMat', 'mumEx', 'mum'), wedding('stepdad', 'mum'),
    wedding('me', 'wife'), birth('son', 'me', 'wife'), birth('dau', 'me', 'wife'), wedding('son', 'sonWife'), wedding('dauHusband', 'dau'), birth('sonWife', 'sonWifeDad', 'sonWifeMum'), birth('grandson', 'son', 'sonWife'), birth('ggdau', 'grandson', null),
    birth('wife', 'wifeDad', 'wifeMum'), birth('wifeBro', 'wifeDad', 'wifeMum'), birth('wifeSis', 'wifeDad', 'wifeMum'), wedding('wifeSisHusband', 'wifeSis'),
    birth('wifeSon', 'wifeEx', 'wife'), wedding('wifeEx', 'wife'), { type: 4, who: [[7, 'wifeEx'], [8, 'wife']] },
    { type: 8, who: [[9, 'adopted'], [10, 'me'], [11, 'wife']] }, birth('loveChild', 'me', 'lover'), birth('lover', 'loverDad', null), birth('unknown', 'dad', 'mum'),
  ]);
});

describe('relationship', () => {
  it.each([
    ['me', 'dad', 'отец'], ['me', 'mum', 'мать'], ['me', 'son', 'сын'], ['me', 'dau', 'дочь'], ['me', 'gdad', 'дедушка'], ['me', 'gmum', 'бабушка'], ['me', 'ggdad', 'прадед'],
    ['me', 'gggmum', 'прапрабабушка'], ['me', 'g4', 'пра(3)дед'], ['me', 'grandson', 'внук'], ['me', 'ggdau', 'правнучка'], ['gggmum', 'me', 'праправнук'], ['g4', 'me', 'пра(3)внук'],
    ['me', 'bro', 'брат'], ['me', 'sis', 'сестра'], ['me', 'twin', 'брат-близнец'], ['me', 'unknown', 'брат или сестра'], ['me', 'halfPat', 'единокровная сестра'], ['me', 'halfMat', 'единоутробный брат'],
    ['me', 'uncle', 'дядя'], ['me', 'auntX', 'тётя'], ['me', 'cousin', 'двоюродный брат'], ['me', 'cousinDau', 'двоюродная племянница'], ['me', 'nephew', 'племянник'], ['me', 'niece2', 'внучатая племянница'],
    ['dad', 'niece2', 'правнучка'], ['uncle', 'niece2', 'правнучатая племянница'], ['me', 'guncle', 'двоюродный дедушка'], ['me', 'gson', 'двоюродный дядя'], ['me', 'second', 'троюродная сестра'], ['son', 'guncle', 'двоюродный прадедушка'],
    ['cousinDau', 'son', 'троюродный брат'],
    ['me', 'wife', 'жена'], ['wife', 'me', 'муж'], ['me', 'wifeDad', 'тесть'], ['me', 'wifeMum', 'тёща'], ['wife', 'dad', 'свёкор'], ['wife', 'mum', 'свекровь'],
    ['me', 'wifeBro', 'шурин'], ['me', 'wifeSis', 'свояченица'], ['me', 'wifeSisHusband', 'свояк'], ['wife', 'bro', 'деверь'], ['wife', 'sis', 'золовка'], ['wife', 'broWife', 'невестка'],
    ['me', 'dauHusband', 'зять'], ['me', 'sonWife', 'невестка'], ['me', 'sisHusband', 'зять'], ['me', 'broWife', 'невестка'], ['me', 'sonWifeDad', 'сват'], ['me', 'sonWifeMum', 'сватья'],
    ['me', 'stepmum', 'мачеха'], ['me', 'stepdad', 'отчим'], ['stepmum', 'me', 'пасынок'], ['stepdad', 'sis', 'падчерица'], ['me', 'stepbro', 'сводный брат'], ['me', 'wifeSon', 'пасынок'],
    ['wife', 'wifeEx', 'бывший муж'], ['me', 'wifeEx', 'бывший муж жены'], ['me', 'lover', 'мать ребёнка'], ['me', 'loverDad', 'отец матери ребёнка'],
    ['me', 'adopted', 'приёмная дочь'], ['adopted', 'me', 'приёмный отец'], ['adopted', 'wife', 'приёмная мать'], ['son', 'adopted', 'приёмная сестра'], ['adopted', 'dad', 'отец приёмного отца'],
    ['me', 'uncleWife', 'жена дяди'], ['me', 'cousinWife', 'жена двоюродного брата'], ['wife', 'cousin', 'двоюродный брат мужа'], ['wife', 'nephew', 'племянник мужа'], ['wife', 'g4', 'пра(3)дед мужа'],
    ['me', 'me', 'тот же человек'],
  ])('%s → %s: %s', (a, b, term) => { expect(relationship(f.m, f.id(a), f.id(b))?.term).toBe(term); });

  it('gives the path and the chain', () => {
    const r = relationship(f.m, f.id('me'), f.id('wifeMum'))!;
    expect(r.path.map(f.key)).toEqual(['me', 'wife', 'wifeMum']);
    expect(r.description).toBe('мать жены');
    const c = relationship(f.m, f.id('me'), f.id('cousin'))!;
    expect(c.path.map(f.key)).toEqual(['me', 'dad', 'gdad', 'uncle', 'cousin']);
    expect(c.description).toBe('сын брата отца; общие предки: gdad и gmum');
    expect(relationship(f.m, f.id('me'), f.id('guncle'))!.description).toContain('второй общий предок неизвестен');
  });
  it('returns null for strangers', () => { expect(relationship(f.m, f.id('me'), f.id('stranger'))).toBeNull(); });
  it('counts degrees', () => {
    expect(bloodTerm(8, 8, 1).nom).toBe('8-юродный брат');
    expect(bloodTerm(5, 3, 2).nom).toBe('четвероюродная бабушка');
    expect(bloodTerm(4, 0, 0).nom).toBe('прапрадед или прапрабабушка');
    expect(bloodTerm(1, 5, 1).gen).toBe('праправнучатого племянника');
  });
  it('survives a person who is their own ancestor', async () => {
    const x = await build({ a: M, b: M, c: M }, [birth('a', 'b', null), birth('b', 'a', null), birth('c', 'a', null)]);
    expect(relationship(x.m, x.id('a'), x.id('b'))?.term).toMatch(/отец|сын/);
    expect(relationship(x.m, x.id('c'), x.id('b'))?.term).toBe('дедушка');
  });
  it('names everyone in the Pushkin sample', () => {
    const m = pushkin();
    const of = makeKinship(m, 2);
    expect(of(18)?.term).toBe('прадед');
    expect(of(22)?.term).toBe('жена');
    expect(of(7)?.term).toBe('брат');
    expect(of(54)?.term).toBe('двоюродная сестра');
    for (const p of m.persons.keys()) for (const q of m.persons.keys()) { const r = relationship(m, p, q)!; expect(r.term).not.toMatch(/undefined/); expect([r.path[0], r.path.at(-1)]).toEqual([p, q]); }
  });
});
