import { extname, basename } from 'node:path';

export class HttpError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

export const proposalFields = {
  title: ['Название', 120], description: ['Описание', 4000], goals: ['Цели', 2000],
  requirements: ['Требования', 4000], stack: ['Стек', 500], due: ['Срок', 10],
  outcome: ['Ожидаемый результат', 2000], roles: ['Роли в команде', 500]
};

export function textField(input, label, max, required = true) {
  if (input == null && !required) return '';
  if (typeof input !== 'string' || (required && !input.trim()) || input.trim().length > max) {
    throw new HttpError(422, `Поле «${label}» должно содержать ${required ? 'от 1 до' : 'не более'} ${max} символов.`);
  }
  return input.trim();
}

export function dateField(input, label, required = true) {
  if (!input && !required) return null;
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) {
    throw new HttpError(422, `Укажи корректную дату в поле «${label}».`);
  }
  const time = new Date(`${input}T00:00:00Z`);
  if (!Number.isFinite(+time) || time.toISOString().slice(0, 10) !== input) {
    throw new HttpError(422, `Укажи корректную дату в поле «${label}».`);
  }
  return input;
}

export function proposalData(input = {}, complete = false) {
  const clean = {};
  const errors = {};
  for (const [key, [label, limit]] of Object.entries(proposalFields)) {
    try {
      clean[key] = key === 'due'
        ? dateField(input?.[key], label, complete) ?? ''
        : textField(input?.[key], label, limit, complete);
    } catch (error) {
      errors[key] = error.message;
    }
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Проверь поля технического задания.', errors);
  return clean;
}

export function linkField(value, label) {
  const address = textField(value, label, 900);
  try {
    const url = new URL(address);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw new HttpError(422, `Укажи корректную ссылку HTTP или HTTPS в поле «${label}».`);
  }
}

export function profileData(input, role) {
  const course = textField(input?.course, 'Курс', 1, role === 'student');
  if (course && !/^[1-6]$/.test(course)) throw new HttpError(422, 'Выбери курс от 1 до 6.');
  const skills = input?.skills ?? [];
  const links = input?.links ?? [];
  const freeHours = input?.freeHours ?? 0;
  if (!Number.isInteger(freeHours) || freeHours < 0 || freeHours > 40) {
    throw new HttpError(422, 'Свободное время должно быть целым числом от 0 до 40 часов.');
  }
  if (input?.emailEnabled !== undefined && typeof input.emailEnabled !== 'boolean') {
    throw new HttpError(422, 'Настройка почты должна быть включена или выключена.');
  }
  if (!Array.isArray(skills) || skills.length > 12 || !Array.isArray(links) || links.length > 6) {
    throw new HttpError(422, 'Допустимо до 12 навыков и до 6 ссылок.');
  }
  return {
    fullName: textField(input?.fullName, 'ФИО', 120),
    faculty: textField(input?.faculty, 'Факультет', 100),
    course,
    skills: [...new Set(skills.map((skill) => textField(skill, 'Навык', 30)))],
    freeHours, emailEnabled: input?.emailEnabled === true,
    portfolio: textField(input?.portfolio, 'Портфолио', 2000, false),
    links: [...new Set(links.map((link) => linkField(link, 'Ссылка')))]
  };
}

export function fileInfo(file) {
  if (!file || file.size === 0) throw new HttpError(422, 'Выбери непустой файл.');
  // Multipart clients commonly send file names as UTF-8 bytes interpreted as Latin-1.
  const rawName = Buffer.from(file.originalname, 'latin1').toString('utf8');
  const name = basename((rawName.includes('\ufffd') ? file.originalname : rawName)
    .replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 160);
  const bytes = file.buffer;
  const signatures = {
    '.pdf': ['application/pdf', () => bytes.subarray(0, 5).toString() === '%PDF-'],
    '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      () => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))
        && bytes.includes(Buffer.from('[Content_Types].xml'))
        && bytes.includes(Buffer.from('word/document.xml'))],
    '.png': ['image/png', () => bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))],
    '.jpg': ['image/jpeg', () => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255],
    '.jpeg': ['image/jpeg', () => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255],
    '.webp': ['image/webp', () => bytes.subarray(0, 4).toString() === 'RIFF'
      && bytes.subarray(8, 12).toString() === 'WEBP']
  };
  const expected = signatures[extname(name).toLowerCase()];
  if (!expected?.[1]()) throw new HttpError(422, 'Допустимы PDF, DOCX, PNG, JPEG и WebP. Проверь тип файла.');
  return { name, mime: expected[0] };
}
