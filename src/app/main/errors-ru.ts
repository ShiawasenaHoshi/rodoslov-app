/** Core errors are English (CLI, logs); the window shows them in Russian. */
const RULES: readonly (readonly [RegExp, string | ((m: RegExpExecArray) => string)])[] = [
  [/is being edited by user "(.+?)"/, (m) => `Файл сейчас редактирует пользователь «${m[1]}». Закройте его там и попробуйте снова.`],
  [/is being edited by "(.+?)"/, (m) => `Этот файл сейчас редактирует пользователь «${m[1]}».`],
  [/changed on disk since it was opened|changed on disk during save/, 'Файл изменился на диске, пока был открыт здесь. Чтобы не затереть чужие изменения, ничего не записано. Сохраните свою версию через «Сохранить как…».'],
  [/disappeared since it was opened/, 'Файл исчез с диска (переименован или удалён). Сохраните свою версию через «Сохранить как…».'],
  [/the choices contradict each other: (.+)/, (m) => `Выбранное не сходится. ${m[1]}. Поправьте выбор у этой записи.`],
  [/the target is one of the merged files/, 'Результат нельзя записать поверх одного из объединяемых файлов. Выберите другое имя.'],
  [/both sides are the same file/, 'Это один и тот же файл. Выберите два разных.'],
  [/is read-only/, 'Файл защищён от записи, поэтому ничего не записано. Снимите защиту или сохраните древо под другим именем.'],
  [/two records share one guid/, 'В одном из файлов две записи с одним и тем же внутренним номером. Объединить такой файл без потерь нельзя, поэтому ничего не сделано.'],
  [/does not exist/, 'Файл не найден.'],
  [/document is linked/, 'Этот документ сюда уже привязан.'],
  [/already has a (father|mother)|allows 1/, 'Эта роль в событии уже занята.'],
  [/already/, 'Такой участник или файл уже есть.'],
  [/not allowed/, 'Такая роль не подходит этому событию.'],
  [/sex/, 'Пол человека не подходит к его роли в событии.'],
  [/dates contradict/, 'Так переставить нельзя: порядок противоречит датам событий.'],
  [/inside itself/, 'Место не может входить само в себя.'],
  [/type of an event with participants/, 'Тип события с участниками изменить нельзя. Создайте новое событие.'],
  [/different parents/, 'У этих людей указаны разные родители. Сначала объедините или уберите родителей.'],
  [/parent and child/, 'Это родитель и ребёнок, объединить их нельзя.'],
  [/different roles in the same event/, 'Эти люди участвуют в одном событии в разных ролях, объединить их нельзя.'],
  [/coordinates out of range|bad number/, 'Неверное число или координаты.'],
  [/bad frame/, 'Рамка слишком мала.'],
  [/built-in types/, 'Встроенные типы, роли и поля удалить нельзя.'],
  [/newer version of Rodoslov/, 'Этот файл сделан в более новой версии Родослова. Обновите программу.'],
  [/is not a whole \.rodo file|the written file/, 'Файл .rodo повреждён или записан не до конца. Попробуйте копию с расширением .bak рядом с ним.'],
  [/is damaged inside/, 'Этот документ внутри файла повреждён.'],
  [/no tree in the archive/, 'В архиве нет файла .atdb или .rodo.'],
  [/not a database|not a Genery|schema/i, 'Это не файл .atdb или его версия не поддерживается.'],
];
export function errorRu(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/[а-яё]/i.test(text) && !/["`]/.test(text)) return text;
  for (const [re, out] of RULES) {
    const m = re.exec(text);
    if (m) return typeof out === 'string' ? out : out(m);
  }
  return `Не получилось: ${text}`;
}
