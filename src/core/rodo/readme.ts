/** First entry of every `.rodo`, for whoever looks inside without Rodoslov. */
export const README = `РОДОСЛОВ: СЕМЕЙНОЕ ДРЕВО И ВСЕ ЕГО ДОКУМЕНТЫ В ОДНОМ ФАЙЛЕ
(English below)

Это обычный ZIP. Чтобы достать всё без программы, смените расширение на .zip и распакуйте.
  tree.sqlite    само древо, база SQLite: те же таблицы, что в файле .atdb, и таблицы rodoslov_*
  files/         сканы и другие документы. Файлы .jxl — это фотографии JPEG, сжатые без потерь:
                 их показывают многие программы, а «djxl скан.jpg.jxl скан.jpg» (libjxl) вернёт исходный файл байт в байт
  manifest.json  список документов: путь, как сжат, размер и SHA-256 исходного файла
  seal.txt       отпечаток последнего сохранения Родослова; его не трогать

ЕСЛИ ФАЙЛ МЕНЯЕТ ПРОГРАММА ИЛИ ИИ, МИМО РОДОСЛОВА
1. Добавьте в tree.sqlite, в таблицу rodoslov_outside, строку о себе: kind — 'ai' или 'program', name — имя,
   at — время, note — что и зачем изменено.
2. Не подписывайтесь человеком, даже если правку попросил человек.
3. Решения человека надёжнее ваших. Если последняя запись о значении в rodoslov_changes имеет kind = 'human',
   не меняйте его сами: изложите человеку доводы и спросите.
4. seal.txt не меняйте. Родослов сам найдёт, что изменилось, и покажет это человеку.

RODOSLOV: A FAMILY TREE AND ALL ITS DOCUMENTS IN ONE FILE

This is an ordinary ZIP. To get everything out without the program, rename it to .zip and unpack.
  tree.sqlite    the tree, a SQLite database: the tables of an .atdb file plus tables rodoslov_*
  files/         scans and other documents. A .jxl file is a JPEG packed without loss: many programs show it,
                 and "djxl scan.jpg.jxl scan.jpg" (libjxl) gives the original back byte for byte
  manifest.json  the list of documents: path, how it is packed, size and SHA-256 of the original
  seal.txt       a fingerprint of the last save by Rodoslov; leave it alone

IF A PROGRAM OR AN AI CHANGES THIS FILE, OUTSIDE RODOSLOV
1. Add a row about yourself to the table rodoslov_outside in tree.sqlite: kind is 'ai' or 'program', name is your name,
   at is the time, note says what you changed and why.
2. Never sign as a human, even when a human asked for the change.
3. A human's decisions are more reliable than yours. When the last row about a value in rodoslov_changes has
   kind = 'human', do not change the value yourself: give the human your reasons and ask.
4. Do not change seal.txt. Rodoslov finds what has changed and shows it to the human.
`;
