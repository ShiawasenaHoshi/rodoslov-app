/** Core errors are English (CLI, logs); the window shows them in Russian. */
const RULES: readonly (readonly [RegExp, string | ((m: RegExpExecArray) => string)])[] = [
  [/is being edited by user "(.+?)"/, (m) => `Файл сейчас редактирует пользователь «${m[1]}». Закройте его там и попробуйте снова.`],
  [/is being edited by "(.+?)"/, (m) => `Этот файл сейчас редактирует пользователь «${m[1]}».`],
  [/changed on disk since it was opened|changed on disk during save/, 'Файл изменился на диске, пока был открыт здесь. Чтобы не затереть чужие изменения, ничего не записано. Сохраните свою версию через «Сохранить как…».'],
  [/disappeared since it was opened/, 'Файл исчез с диска (переименован или удалён). Сохраните свою версию через «Сохранить как…».'],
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
  [/no \.atdb file in the archive/, 'В архиве нет файла .atdb.'],
  [/not a database|not a Genery|schema/i, 'Это не файл «Древа Жизни» или его версия не поддерживается.'],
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
