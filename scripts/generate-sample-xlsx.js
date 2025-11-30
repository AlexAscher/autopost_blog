const xlsx = require('xlsx');
const fs = require('fs');

const messages = [
  ['Welcome! This is a sample message.'],
  ['Hello! Have a great day.'],
  ['This is a test message from autopost.']
];

const recipients = [
  ['1234567890'],
  ['15551234567']
];

const wb = xlsx.utils.book_new();
wb.SheetNames.push('Messages');
wb.SheetNames.push('Recipients');
wb.Sheets['Messages'] = xlsx.utils.aoa_to_sheet([['message'], ...messages]);
wb.Sheets['Recipients'] = xlsx.utils.aoa_to_sheet([['phone'], ...recipients]);

const fileName = 'sample.xlsx';
xlsx.writeFile(wb, fileName);
console.log('Wrote', fileName);
