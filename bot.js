const express = require('express');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const app = express();
app.use(express.json());

const TOKEN = process.env.TOKEN;
const PHONE_ID = process.env.PHONE_ID;
const VERIFY = process.env.VERIFY_TOKEN || "mypassword123";
const OWNER_NUMBER = process.env.OWNER_NUMBER || ""; // e.g. 263783264675
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);

const users = {};

const WELCOME = `👋 Welcome!

How can we help you today?

Type 1 for My Chauffeur Zim 🚕
Type 2 for PaMusika 🛒
Type 3 for Support 📞`;

const PRICES = `💰 My Chauffeur Zim Prices

$1.00 per kilometer plus $0.50 driver fee making it a total of $1.50

Example:
10km trip = $15.00

Type 1 to Book a Ride`;

async function send(to, text) {
  await axios.post(`https://graph.facebook.com/v21.0/${PHONE_ID}/messages`, {
    messaging_product: "whatsapp",
    to: to,
    text: { body: text }
  }, { headers: { Authorization: `Bearer ${TOKEN}` } });
}

async function getDistanceKm(pickup, destination, city) {
  try {
    async function geocode(place) {
      const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(place + ', ' + city + ', Zimbabwe')}&limit=1`;
      const res = await fetch(url, { headers: { 'User-Agent': 'MyChauffeurZim/1.0' } });
      const data = await res.json();
      if (!data[0]) return null;
      return { lat: data[0].lat, lon: data[0].lon };
    }
    const from = await geocode(pickup);
    const to = await geocode(destination);
    if (!from || !to) return null;
    const routeRes = await fetch(`https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=false`);
    const routeData = await routeRes.json();
    if (!routeData.routes?.[0]) return null;
    return (routeData.routes[0].distance / 1000).toFixed(1);
  } catch (e) { console.log(e.message); return null; }
}

// Webhook verification for Meta
app.get('/webhook', (req, res) => {
  if (req.query['hub.verify_token'] === VERIFY) res.send(req.query['hub.challenge']);
  else res.sendStatus(403);
});

// Incoming messages from Meta
app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const msg = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!msg) return;
    const from = msg.from;
    const body = msg.text?.body || '';
    const text = body.trim().toLowerCase();

    if (!users[from]) users[from] = { step: 'menu' };
    const u = users[from];
    const reply = (txt) => send(from, txt);

    if (text === 'hi' || text === 'hello' || text === 'start' || text === 'menu' || text === '0') {
      u.step = 'menu';
      return await reply(WELCOME);
    }

    // --- MAIN MENU ---
    if (u.step === 'menu') {
      if (text === '1') { u.step = 'chauffeur_menu'; return await reply(`🚕 My Chauffeur Zim\n\nType 1 to Book a Ride\nType 2 for Prices\nType 0 for Main Menu`); }
      if (text === '2') { u.step = 'pamusika_menu'; return await reply(`🛒 Welcome to PaMusika!\n\nType 1 - Groceries\nType 2 - Fresh Produce\nType 3 - Household\nType 0 for Main Menu`); }
      if (text === '3') return await reply(`📞 Support\n\nCall / WhatsApp us on 0783 264 675\n\nType 0 for Main Menu`);
    }

    // --- CHAUFFEUR ---
    if (u.step === 'chauffeur_menu') {
      if (text === '1') { u.step = 'pickup'; return await reply(`Great! Let's book your ride 🚕\n\nWhere should we pick you up?`); }
      if (text === '2') return await reply(PRICES);
    }
    if (u.step === 'pickup') { u.pickup = body.trim(); u.step = 'destination'; return await reply(`Pickup: ${u.pickup}\n\nWhere are you going to?`); }
    if (u.step === 'destination') { u.destination = body.trim(); u.step = 'city'; return await reply(`From: ${u.pickup}\nTo: ${u.destination}\n\nWhich city? e.g. Harare, Bulawayo, Mutare`); }
    if (u.step === 'city') {
      u.city = body.trim();
      await reply('Calculating distance... please wait');
      const autoKm = await getDistanceKm(u.pickup, u.destination, u.city);
      if (autoKm) {
        u.km = parseFloat(autoKm); u.total = (u.km * 1.50).toFixed(2); u.step = 'distance_confirm';
        return await reply(`Distance Found!\n\nFrom: ${u.pickup}\nTo: ${u.destination}\nCity: ${u.city}\nDistance: ~${u.km}km\n\nReply YES to use ${u.km}km, or send a different number.`);
      } else {
        u.step = 'distance_manual';
        return await reply(`I couldn't auto-calculate it.\n\nHow many kilometers? Send number, e.g. 10`);
      }
    }
    if (u.step === 'distance_confirm') {
      if (text === 'yes') { u.step = 'name'; return await reply('Perfect! What is your name?'); }
      const km = parseFloat(text);
      if (!isNaN(km)) { u.km = km; u.total = (km * 1.50).toFixed(2); u.step = 'name'; return await reply(`Got it, using ${km}km.\n\nWhat is your name?`); }
      return await reply('Reply YES or send a different number.');
    }
    if (u.step === 'distance_manual') {
      const km = parseFloat(text);
      if (isNaN(km)) return await reply('Please send just the number, e.g. 10');
      u.km = km; u.total = (km * 1.50).toFixed(2); u.step = 'name';
      return await reply('Got it! What is your name?');
    }
    if (u.step === 'name') {
      u.name = body.trim(); u.step = 'confirm';
      await supabase.from('bookings').insert([{ phone: from, customer_name: u.name, pickup: u.pickup, destination: u.destination, city: u.city, distance_km: u.km, price: u.total, status: 'pending' }]);
      return await reply(`✅ Price Estimate\n\nName: ${u.name}\nFrom: ${u.pickup}\nTo: ${u.destination}\nCity: ${u.city}\nDistance: ${u.km}km\n\nYour total: $${u.total}\n\nReply YES to confirm, or type 0 to start again.`);
    }
    if (u.step === 'confirm' && text === 'yes') {
      u.step = 'menu';
      await reply('✅ Booking confirmed! A driver will contact you shortly.\n\nType 0 for Main Menu.');
      if (OWNER_NUMBER) await send(OWNER_NUMBER, `🚨 NEW BOOKING - Chauffeur\n\nName: ${u.name}\nPhone: ${from}\nFrom: ${u.pickup}\nTo: ${u.destination}\nCity: ${u.city}\nDistance: ${u.km}km\nTotal: $${u.total}`);
      return;
    }

    // --- PAMUSIKA ---
    if (u.step === 'pamusika_menu') {
      if (text === '1' || text === '2' || text === '3') {
        u.pamusika_cat = text === '1' ? 'Groceries' : text === '2' ? 'Fresh Produce' : 'Household';
        u.step = 'pamusika_order';
        return await reply(`You chose: ${u.pamusika_cat}\n\nWhat items do you want? Type your list, e.g. 2kg Sugar, 1L Oil, Bread`);
      }
    }
    if (u.step === 'pamusika_order') { u.pamusika_items = body.trim(); u.step = 'pamusika_location'; return await reply(`Order: ${u.pamusika_items}\n\nWhere should we deliver?`); }
    if (u.step === 'pamusika_location') { u.pamusika_location = body.trim(); u.step = 'pamusika_name'; return await reply(`Delivery to: ${u.pamusika_location}\n\nWhat is your name?`); }
    if (u.step === 'pamusika_name') {
      u.pamusika_name = body.trim();
      await supabase.from('pamusika_orders').insert([{ phone: from, customer_name: u.pamusika_name, items: u.pamusika_items, category: u.pamusika_cat, delivery_address: u.pamusika_location, status: 'pending' }]);
      u.step = 'menu';
      await reply(`✅ PaMusika Order Received!\n\nName: ${u.pamusika_name}\nItems: ${u.pamusika_items}\nDelivery: ${u.pamusika_location}\n\nWe will confirm price + delivery fee shortly.\n\nType 0 for Main Menu.`);
      if (OWNER_NUMBER) await send(OWNER_NUMBER, `🛒 NEW PAMUSIKA ORDER\n\nName: ${u.pamusika_name}\nPhone: ${from}\nItems: ${u.pamusika_items}\nDelivery: ${u.pamusika_location}`);
      return;
    }

  } catch (e) { console.log('Message error:', e.message); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log("Bot running on " + PORT));
