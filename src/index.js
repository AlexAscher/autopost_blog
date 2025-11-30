#!/usr/bin/env node
const { program } = require('commander');
const dotenv = require('dotenv');
const path = require('path');
const { readColumn } = require('./google-sheets');
const { initWhatsAppClient, sendMessage } = require('./whatsapp');

const cron = require('node-cron');
const fs = require('fs');
dotenv.config({ path: path.join(process.cwd(), '.env') });

program
  .option('-s, --sheet-id <id>', 'Google Sheets spreadsheetId (required)')
  .option('--messages-range <range>', 'Range for messages column', 'Messages!A2:A')
  .option('--recipients-range <range>', 'Range for recipients column', 'Recipients!A2:A')
  .option('--key-file <path>', 'Service account key JSON file path (defaults to env var GOOGLE_SERVICE_ACCOUNT_KEY_FILE)')
  .option('--drive-file-id <id>', 'Google Drive file id (XLSX) to download and parse')
  .option('--local-xlsx <path>', 'Parse a local XLSX file instead of Google Sheets (for testing)')
  .option('--dry-run', 'Do not actually send messages', false)
  .option('--delay <ms>', 'Delay between messages in ms', parseInt, 1500)
  .option('--cron <expr>', 'Cron expression to schedule a run (e.g. "0 9 * * *" for 9:00 UTC every day)')
  .option('--daily-at <HH:MM>', 'Daily schedule time in 24h format (example: 09:00) — convenience over --cron')
  .option('--batch-size <n>', 'Send this many messages per batch (then pause)', parseInt, 40)
  .option('--batch-pause <minutes>', 'Pause minutes between batches when batching', parseInt, 15)
  .option('--per-run <n>', 'Maximum number of recipients to process per run (default: all)', parseInt)
  .option('--per-day <n>', 'Maximum number of recipients to send per day (optional per-day cap)', parseInt)
  .option('--persist-file <path>', 'Path to persist counts and state between runs', 'send_state.json')
  .parse(process.argv);

const opts = program.opts();
if (!opts.sheetId && !opts.driveFileId && !opts.localXlsx) {
  console.error('Missing --sheet-id or --drive-file-id or --local-xlsx. You must provide one to load messages/recipients.');
  process.exit(1);
}

const keyFilePath = opts.keyFile || process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || path.join(process.cwd(), 'service-account.json');

function loadState(persistFile) {
  try {
    if (fs.existsSync(persistFile)) {
      return JSON.parse(fs.readFileSync(persistFile, 'utf8'));
    }
  } catch (err) {
    console.warn('Could not read state file:', err.message);
  }
  return { dailyCounts: {}, lastRun: null, sentRecipients: {} };
}

function saveState(persistFile, state) {
  try {
    fs.writeFileSync(persistFile, JSON.stringify(state, null, 2));
  } catch (err) {
    console.warn('Could not write state file:', err.message);
  }
}
async function mainOnce() {
  console.log('Reading recipients and messages from Google Sheet...');
  let messages = [];
  let recipients = [];
  if (opts.localXlsx) {
    const { readXlsxFromLocal } = require('./google-sheets');
    const sheets = readXlsxFromLocal(opts.localXlsx);
    messages = sheets['Messages'] || Object.values(sheets)[0] || [];
    recipients = sheets['Recipients'] || Object.values(sheets)[1] || [];
  } else if (opts.driveFileId) {
    const { readXlsxFromDrive } = require('./google-sheets');
    const sheets = await readXlsxFromDrive(opts.driveFileId, { keyFilePath });
    // Look for sheet names 'Messages' and 'Recipients' or fallback to first two sheets
    messages = sheets['Messages'] || Object.values(sheets)[0] || [];
    recipients = sheets['Recipients'] || Object.values(sheets)[1] || [];
  } else {
    messages = await readColumn(opts.sheetId, opts.messagesRange, { keyFilePath });
    recipients = await readColumn(opts.sheetId, opts.recipientsRange, { keyFilePath });
  }

  if (!messages || messages.length === 0) {
    console.error('No messages found. Ensure the sheet contains a "Messages" sheet or the range is correct.');
    process.exit(1);
  }
  if (!recipients || recipients.length === 0) {
    console.error('No recipients found. Ensure the sheet contains a "Recipients" sheet or the range is correct.');
    process.exit(1);
  }

  console.log(`Found ${messages.length} messages and ${recipients.length} recipients`);

  if (opts.dryRun) {
    console.log('DRY RUN: no messages will be sent. Sample of randomized sends:');
      const persistFile = opts.persistFile || 'send_state.json';
      const state = loadState(persistFile);
      const now = new Date();
      const todayKey = `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
      state.dailyCounts = state.dailyCounts || {};
      state.dailyCounts[todayKey] = state.dailyCounts[todayKey] || 0;
      const todo = (() => {
        let t = recipients.map(r => r);
        if (opts.perRun) t = t.slice(0, opts.perRun);
        if (opts.perDay) {
          const remaining = Math.max(0, opts.perDay - (state.dailyCounts[todayKey] || 0));
          t = t.slice(0, remaining);
        }
        return t;
      })();
    const sample = todo.slice(0, 10);
    for (const r of sample) {
      const message = messages[Math.floor(Math.random() * messages.length)];
      console.log(`-> ${r}: ${message}`);
    }
    return;
  }

  console.log('Initializing WhatsApp client...');
  const client = await initWhatsAppClient();

  // State persistence for per-day counts
  const persistFile = opts.persistFile || 'send_state.json';
  const state = loadState(persistFile);
  const now = new Date();
  const todayKey = `${now.getUTCFullYear()}-${now.getUTCMonth() + 1}-${now.getUTCDate()}`;
  state.dailyCounts = state.dailyCounts || {};
  state.dailyCounts[todayKey] = state.dailyCounts[todayKey] || 0;
  state.sentRecipients = state.sentRecipients || {};
  state.sentRecipients[todayKey] = state.sentRecipients[todayKey] || [];

  let success = 0;
  let failed = 0;
  // Optionally shuffle recipients so same recipients aren't always first
  const rand = (arr) => arr.sort(() => (Math.random() > 0.5 ? 1 : -1));
  // Exclude recipients already sent to today
  let todo = recipients.map(r => r).filter(r => !state.sentRecipients[todayKey].includes(r));
  if (!opts.perRun && opts.perRun !== 0) opts.perRun = null; // keep unless provided
  if (opts.perRun) todo = todo.slice(0, opts.perRun);
  // Apply per-day cap by looking at state
  if (opts.perDay) {
    const sentToday = state.dailyCounts[todayKey] || 0;
    const remaining = Math.max(0, opts.perDay - sentToday);
    if (remaining <= 0) {
      console.log('Daily cap reached; nothing to send today');
      saveState(persistFile, state);
      return { sent: 0, failed: 0 };
    }
    todo = todo.slice(0, remaining);
  }

  const batchSize = opts.batchSize || 0;
  const batchPause = (opts.batchPause || 15) * 60 * 1000;

  // Send logic: support batching and pauses
  async function sendBatch(list) {
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      const message = messages[Math.floor(Math.random() * messages.length)];
      try {
        const result = await sendMessage(client, r, message);
        console.log(`Sent to ${r} ok: ${result.id ? result.id._serialized : 'ok'}`);
        success += 1;
        state.dailyCounts[todayKey] += 1;
        state.sentRecipients[todayKey].push(r);
      } catch (err) {
        console.error(`Failed sending to ${r}:`, err.message || err);
        failed += 1;
      }
      if (opts.delay) await new Promise(resolve => setTimeout(resolve, opts.delay));
    }
  }

  // If no batching: just send all
  if (!batchSize || batchSize <= 0) {
    await sendBatch(todo);
  } else {
    // Chunk into batches
    const chunks = [];
    for (let i = 0; i < todo.length; i += batchSize) chunks.push(todo.slice(i, i + batchSize));
    for (let b = 0; b < chunks.length; b += 1) {
      console.log(`Sending batch ${b + 1}/${chunks.length} (${chunks[b].length} recipients)`);
      await sendBatch(chunks[b]);
      // if not the last batch, pause
      if (b < chunks.length - 1) {
        console.log(`Pausing for ${batchPause / 1000 / 60} minutes between batches...`);
        await new Promise(resolve => setTimeout(resolve, batchPause));
      }
    }
  }
  saveState(persistFile, state);
  console.log(`Done. Success: ${success}, Failed: ${failed}`);
  process.exit(0);
  return true;
}

async function main() {
  // Choose scheduling vs one-off run
  if (opts.cron) {
    console.log('Scheduling task using cron expression:', opts.cron);
    cron.schedule(opts.cron, async () => {
      try {
        await mainOnce();
      } catch (err) {
        console.error('Scheduled run failed:', err.message || err);
      }
    });
    // keep process alive
  } else if (opts.dailyAt) {
    const parts = opts.dailyAt.split(':');
    if (parts.length !== 2) {
      console.error('--daily-at must be in HH:MM format');
      process.exit(1);
    }
    const minute = parseInt(parts[1], 10);
    const hour = parseInt(parts[0], 10);
    const cronExpr = `${minute} ${hour} * * *`;
    console.log('Scheduling daily task at', opts.dailyAt, '(cron:', cronExpr, ')');
    cron.schedule(cronExpr, async () => {
      try {
        await mainOnce();
      } catch (err) {
        console.error('Scheduled run failed:', err.message || err);
      }
    });
  } else {
    // one-off run now
    try {
      await mainOnce();
    } catch (err) {
      console.error('Run failed:', err.message || err);
      process.exit(2);
    }
  }
}

main().catch(err => {
  console.error(err);
  process.exit(2);
});
