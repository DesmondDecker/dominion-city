const FIELD_BY_HEADER = {
  firstname: 'firstName',
  lastname: 'lastName',
  phone: 'phone',
  email: 'email',
  status: 'status',
  dateofbirth: 'dateOfBirth',
  dob: 'dateOfBirth',
  address: 'address',
  occupation: 'occupation',
  name: 'fullName',
  fullname: 'fullName',
  profession: 'occupation',
  phonenumber: 'phone',
};

export function memberFieldForHeader(header) {
  return FIELD_BY_HEADER[String(header || '').toLowerCase().replace(/[^a-z]/g, '')] || null;
}

function parseRecords(text) {
  const records = [];
  let record = [];
  let value = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;

  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        value += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
      } else {
        value += character;
        if (character === '\n') line++;
      }
      continue;
    }

    if (character === '"' && value.length === 0) {
      quoted = true;
    } else if (character === ',') {
      record.push(value.trim());
      value = '';
    } else if (character === '\n') {
      record.push(value.trim());
      if (record.some((cell) => cell)) records.push({ line: recordLine, cells: record });
      record = [];
      value = '';
      line++;
      recordLine = line;
    } else if (character !== '\r') {
      value += character;
    }
  }

  if (quoted) throw new Error('CSV contains an unclosed quoted field.');
  record.push(value.trim());
  if (record.some((cell) => cell)) records.push({ line: recordLine, cells: record });
  return records;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseMemberCsv(text) {
  const content = text.replace(/^\uFEFF/, '');
  return parseMemberRecords(parseRecords(content));
}

export function parseMemberRecords(records) {
  if (records.length < 2) throw new Error('Member file must include a header row and at least one member.');

  const headers = records[0].cells.map(memberFieldForHeader);
  if ((!headers.includes('firstName') || !headers.includes('lastName')) && !headers.includes('fullName')) {
    throw new Error('File headers must include firstName and lastName, or a full NAME column.');
  }

  const rows = [];
  const errors = [];
  for (const record of records.slice(1)) {
    if (record.cells.length !== headers.length) {
      errors.push(`Row ${record.line}: expected ${headers.length} columns, found ${record.cells.length}.`);
      continue;
    }
    const row = { status: 'member' };
    headers.forEach((field, index) => {
      if (field) row[field] = record.cells[index];
    });
    const fullName = (row.fullName || '').trim();
    if (!row.firstName && fullName) {
      const nameParts = fullName.split(/\s+/);
      row.firstName = nameParts.shift();
      row.lastName = row.lastName || nameParts.join(' ');
    }
    delete row.fullName;
    row.firstName = (row.firstName || '').trim();
    row.lastName = (row.lastName || '').trim();
    if (!row.firstName || !row.lastName) {
      errors.push(`Row ${record.line}: enter firstName and lastName, or a full NAME with at least two words.`);
      continue;
    }
    if (row.status && !['member', 'visitor', 'at-risk'].includes(row.status.toLowerCase())) {
      errors.push(`Row ${record.line}: status must be member, visitor, or at-risk.`);
      continue;
    }
    row.status = row.status ? row.status.toLowerCase() : 'member';
    if (row.dateOfBirth && !validDate(row.dateOfBirth)) {
      errors.push(`Row ${record.line}: dateOfBirth must be a valid YYYY-MM-DD date.`);
      continue;
    }
    rows.push({ ...row, sourceLine: record.line, clientOperationId: crypto.randomUUID() });
  }
  if (!rows.length && !errors.length) throw new Error('File has no member rows.');
  return { rows, errors };
}

export function memberCsvTemplate() {
  return 'firstName,lastName,phone,email,status,dateOfBirth,address,occupation\r\n' +
    'Ada,Lovelace,+1234567890,ada@example.com,member,1815-12-10,12 Example Street,Mathematician\r\n';
}
