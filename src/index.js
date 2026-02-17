require('dotenv').config();

const axios = require('axios');
const fs = require('fs');
const path = require('path');
const notifier = require('node-notifier');
const { exec, spawn } = require('child_process');
const { chromium } = require('playwright');

const baseUrl = (process.env.CANVAS_BASE_URL || '').replace(/\/$/, '');
const token = process.env.CANVAS_API_TOKEN || '';
const pollInterval = Number(process.env.POLL_INTERVAL_MS || 60000);
const openQuizOnAlert = (process.env.OPEN_QUIZ_ON_ALERT || 'false').toLowerCase() === 'true';
const monitorMode = (process.env.MONITOR_MODE || 'api').toLowerCase();
const quizzesPageUrl = process.env.CANVAS_QUIZZES_PAGE_URL || '';
const browserHeadless = (process.env.BROWSER_HEADLESS || 'false').toLowerCase() === 'true';
const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN || '';
const telegramChatId = process.env.TELEGRAM_CHAT_ID || '';

const courseIds = (process.env.CANVAS_COURSE_IDS || '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

const statePath = path.join(process.cwd(), '.monitor-state.json');

if (!Number.isFinite(pollInterval) || pollInterval < 5000) {
  console.error('POLL_INTERVAL_MS must be a number >= 5000');
  process.exit(1);
}

if (monitorMode !== 'api' && monitorMode !== 'web') {
  console.error('MONITOR_MODE must be either "api" or "web"');
  process.exit(1);
}

if (monitorMode === 'api') {
  if (!baseUrl || !token || courseIds.length === 0) {
    console.error('API mode requires CANVAS_BASE_URL, CANVAS_API_TOKEN, and CANVAS_COURSE_IDS.');
    process.exit(1);
  }
} else {
  if (!quizzesPageUrl) {
    console.error('WEB mode requires CANVAS_QUIZZES_PAGE_URL.');
    process.exit(1);
  }
}

const client = axios.create({
  baseURL: baseUrl,
  headers: {
    Authorization: `Bearer ${token}`,
  },
  timeout: 15000,
});

function loadState() {
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { seenQuizIds: [], seenWebQuizUrls: [] };
  }
}

function saveState(state) {
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

let activeAlertProcess = null;

function playAlertSound(durationMs = 15000) {
  if (activeAlertProcess) {
    activeAlertProcess.kill('SIGTERM');
    activeAlertProcess = null;
  }

  const durationSec = Math.max(1, Math.ceil(durationMs / 1000));
  const soundPath = '/System/Library/Sounds/Glass.aiff';
  const command = `end=$((SECONDS+${durationSec})); while [ $SECONDS -lt $end ]; do afplay "${soundPath}"; done`;

  activeAlertProcess = spawn('sh', ['-c', command], {
    stdio: 'ignore',
    detached: false,
  });

  activeAlertProcess.on('exit', () => {
    activeAlertProcess = null;
  });
}

function openUrl(url) {
  exec(`open "${url}"`, () => {});
}

async function sendTelegramNotification(title, message, url) {
  if (!telegramBotToken || !telegramChatId) {
    return;
  }

  const text = [title, message, url ? `Link: ${url}` : ''].filter(Boolean).join('\n');

  try {
    await axios.post(
      `https://api.telegram.org/bot${telegramBotToken}/sendMessage`,
      {
        chat_id: telegramChatId,
        text,
        disable_web_page_preview: false,
      },
      {
        timeout: 10000,
      }
    );
  } catch (error) {
    const detail = error.response?.data?.description || error.message;
    console.error('Telegram notification failed:', detail);
  }
}

function sendNotification(title, message, url) {
  notifier.notify({
    title,
    message,
    sound: true,
    wait: false,
  });

  playAlertSound(15000);

  sendTelegramNotification(title, message, url);

  if (openQuizOnAlert && url) {
    openUrl(url);
  }
}

function isAvailableNow(quiz) {
  if (!quiz || quiz.published !== true) return false;

  const now = Date.now();
  const unlockAt = quiz.unlock_at ? new Date(quiz.unlock_at).getTime() : null;
  const lockAt = quiz.lock_at ? new Date(quiz.lock_at).getTime() : null;

  if (unlockAt && now < unlockAt) return false;
  if (lockAt && now > lockAt) return false;

  return true;
}

async function fetchQuizzesForCourse(courseId) {
  const { data } = await client.get(`/api/v1/courses/${courseId}/quizzes`, {
    params: {
      per_page: 100,
    },
  });

  return Array.isArray(data) ? data : [];
}

async function pollApi() {
  const state = loadState();
  const seen = new Set(state.seenQuizIds || []);
  const seenWeb = new Set(state.seenWebQuizUrls || []);

  let discovered = 0;

  for (const courseId of courseIds) {
    try {
      const quizzes = await fetchQuizzesForCourse(courseId);
      const availableQuizzes = quizzes.filter(isAvailableNow);

      for (const quiz of availableQuizzes) {
        const uniqueId = `${courseId}:${quiz.id}`;

        if (!seen.has(uniqueId)) {
          seen.add(uniqueId);
          discovered += 1;

          const url = `${baseUrl}/courses/${courseId}/quizzes/${quiz.id}`;
          const title = quiz.title || `Quiz ${quiz.id}`;

          console.log(`[NEW QUIZ] ${title} (course ${courseId}) -> ${url}`);
          sendNotification('New Canvas Quiz Detected', `${title} in course ${courseId}`, url);
        }
      }
    } catch (error) {
      const detail = error.response?.data || error.message;
      console.error(`Failed to poll course ${courseId}:`, detail);
    }
  }

  saveState({ seenQuizIds: [...seen], seenWebQuizUrls: [...seenWeb] });

  const stamp = new Date().toLocaleTimeString();
  if (discovered === 0) {
    console.log(`[${stamp}] No new quizzes.`);
  } else {
    console.log(`[${stamp}] Found ${discovered} new quiz(es).`);
  }
}

async function collectWebQuizLinks(page) {
  return page.evaluate(() => {
    const anchors = Array.from(document.querySelectorAll('a[href]'));
    const results = [];

    for (const a of anchors) {
      const href = a.href || '';
      if (!/\/courses\/\d+\/quizzes\/\d+/.test(href)) continue;

      const title = (a.textContent || '').trim().replace(/\s+/g, ' ');
      results.push({
        url: href,
        title: title || 'Canvas Quiz',
      });
    }

    const uniqueByUrl = new Map();
    for (const item of results) {
      uniqueByUrl.set(item.url, item);
    }

    return [...uniqueByUrl.values()];
  });
}

async function pollWeb(page) {
  const state = loadState();
  const seen = new Set(state.seenQuizIds || []);
  const seenWeb = new Set(state.seenWebQuizUrls || []);

  await page.goto(quizzesPageUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1200);

  const links = await collectWebQuizLinks(page);
  let discovered = 0;

  for (const quiz of links) {
    if (!seenWeb.has(quiz.url)) {
      seenWeb.add(quiz.url);
      discovered += 1;
      console.log(`[NEW QUIZ] ${quiz.title} -> ${quiz.url}`);
      sendNotification('New Canvas Quiz Detected', quiz.title, quiz.url);
    }
  }

  saveState({ seenQuizIds: [...seen], seenWebQuizUrls: [...seenWeb] });

  const stamp = new Date().toLocaleTimeString();
  if (discovered === 0) {
    console.log(`[${stamp}] No new quizzes.`);
  } else {
    console.log(`[${stamp}] Found ${discovered} new quiz(es).`);
  }
}

async function startApi() {
  console.log('Canvas quiz monitor started in API mode.');
  console.log(`Checking ${courseIds.length} course(s) every ${Math.round(pollInterval / 1000)} second(s).`);

  await pollApi();
  setInterval(pollApi, pollInterval);
}

async function startWeb() {
  console.log('Canvas quiz monitor started in WEB mode (no token).');
  console.log(`Watching ${quizzesPageUrl}`);
  console.log(`Polling every ${Math.round(pollInterval / 1000)} second(s).`);

  const userDataDir = path.join(process.cwd(), '.browser-profile');
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: browserHeadless,
  });

  const page = context.pages()[0] || (await context.newPage());

  await page.goto(quizzesPageUrl, { waitUntil: 'domcontentloaded' });

  console.log('If login is required, complete it in the opened browser window.');
  console.log('Monitoring will continue using this saved browser profile.');

  await pollWeb(page);
  setInterval(() => {
    pollWeb(page).catch((error) => {
      console.error('WEB poll error:', error.message);
    });
  }, pollInterval);
}

async function start() {
  if (monitorMode === 'web') {
    await startWeb();
    return;
  }

  await startApi();
}

start().catch((error) => {
  console.error('Fatal error:', error.message);
  process.exit(1);
});
