const qrcode = require('qrcode-terminal');
const { Client, LocalAuth } = require('whatsapp-web.js');

function initWhatsAppClient(sessionFolder = '.wwebjs_auth') {
  return new Promise((resolve, reject) => {
    const client = new Client({
      authStrategy: new LocalAuth({ clientId: 'autopost_blog', dataPath: sessionFolder }),
      puppeteer: { headless: true }
    });

    client.on('qr', qr => {
      console.log('QR code received — scan with your WhatsApp mobile app:');
      qrcode.generate(qr, { small: true });
    });

    client.on('ready', () => {
      console.log('WhatsApp client is ready');
      resolve(client);
    });

    client.on('auth_failure', (msg) => {
      console.error('AUTH_FAILURE', msg);
      reject(new Error('WhatsApp auth failure'));
    });

    client.initialize();
  });
}

function sanitizePhone(phone) {
  if (!phone) return null;
  // Keep digits only
  const digits = phone.replace(/\D+/g, '');
  if (digits.length < 7) return null; // not a phone
  return digits;
}

async function sendMessage(client, phone, message) {
  const sanitized = sanitizePhone(phone);
  if (!sanitized) throw new Error(`Invalid phone number: ${phone}`);
  // Whatsapp expects numbers in the format 'number@c.us' for contacts
  const numberId = `${sanitized}@c.us`;
  const sent = await client.sendMessage(numberId, message);
  return sent;
}

module.exports = { initWhatsAppClient, sendMessage };
