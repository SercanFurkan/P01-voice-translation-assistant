import { describe, expect, it } from 'vitest';
import { detectSelfIntroduction } from '../src/speakers/self-intro';

const en = (t: string) => detectSelfIntroduction(t, 'en')?.name ?? null;
const tr = (t: string) => detectSelfIntroduction(t, 'tr')?.name ?? null;

describe('detectSelfIntroduction (en)', () => {
  it.each([
    ['Hi, my name is Hasan.', 'Hasan'],
    ["Hello everyone, my name's Rita Lopez and I run sales", 'Rita Lopez'],
    ["Hello, I'm Rita, managing director", 'Rita'],
    ["Uh, hi. I'm Jason Somerville.", 'Jason Somerville'],
    ["And I'm Julian Geddes, the new HR manager.", 'Julian Geddes'],
    ['I am Ana de Armas from finance', 'Ana de Armas'],
    ['Good morning, this is Sue Carpenter.', 'Sue Carpenter'],
    ['Hey all, I’m Tom', 'Tom'],
    ['Hi, this is Hasan speaking', 'Hasan'],
    ['This is Hasan speaking.', 'Hasan'],
  ])('%s', (text, name) => expect(en(text)).toBe(name));

  it.each([
    "I'm sorry, are you saying the budget is gone?",
    "I'm not sure about that",
    "I'm Sorry about the delay",
    "I'm Just checking",
    "I'm really glad to be here",
    'This is a good point',
    'We think I am right',
    "So the thing is I'm Rita Smith Jones Williams",
    'The plan is Monday.',
    "I'm going to share my screen",
    'My name is lowercase',
    '',
    'Okay, so this is Minuvo.',
    'This is Google Meet.',
    'This is Jira.',
    'Well, this is Excel.',
    'Everyone, this is Sarah, she is joining our team.',
    'This is Sarah and she will present.',
    "I'm Turkish.",
    'I am German.',
    "I'm Hasan's manager.",
    "This is Apple's new chip.",
  ])('rejects %s', (text) => expect(en(text)).toBeNull());

  it('ignores unsupported languages', () => expect(detectSelfIntroduction('my name is Hasan', 'de')).toBeNull());
});

describe('detectSelfIntroduction (tr)', () => {
  it.each([
    ['Merhaba, ben Hasan', 'Hasan'],
    ['Benim adım Ayşe Yılmaz', 'Ayşe Yılmaz'],
    ['Selam, ismim Mehmet.', 'Mehmet'],
    ["Merhaba, ben Hasan'ım", 'Hasan'],
    ['İyi günler, ben Özge, ürün yöneticisiyim', 'Özge'],
    ['Ben Can, hoş geldiniz', 'Can'],
    ['Merhaba, adım Deniz.', 'Deniz'],
  ])('%s', (text, name) => expect(tr(text)).toBe(name));

  it.each(['Ben de katılıyorum', 'Ben şimdi başlıyorum', 'Bence bu iyi, ben Pazartesi gelirim', 'Adım adım ilerleyelim', 'Ben bunu yaparım',
    'Ben Mehmet ile konuştum.',
    'Tamam, ben Ali ile hallederim.',
    'Ben Ahmet ve Ayşe ile görüştüm.',
    'Ben Ahmet Bey ile toplantıdaydım.',
    'Ben Google ile görüştüm.',
    'Ben Teams ile bağlandım.',
    'Ben Ali bugün yokum.',
    'Ben Ayşe yeni katıldım.',
    "Ben Ankara'dayım.",
    "Ben Türk'üm.",
    'Ben Pazartesi.',
    'Bir sonraki adım Jira ve Confluence entegrasyonu.',
    'Son adım Figma.',
    'İlk adım Excel olarak belirlendi.',
    'Bu adım Ali ve Veli için.',
  ])(
    'rejects %s',
    (text) => expect(tr(text)).toBeNull(),
  );
});
