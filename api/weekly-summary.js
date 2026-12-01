import { getSessionUser } from "./lib/auth.js";

const START_DATE = "2026-10-01";
const END_DATE = "2026-12-01";

function formatRupiah(value, withPlus = false) {
    const num = Math.round(Number(value) || 0);
    if (num < 0) {
        return "-Rp " + Math.abs(num).toLocaleString("id-ID");
    }
    const prefix = withPlus && num > 0 ? "+Rp " : "Rp ";
    return prefix + num.toLocaleString("id-ID");
}

function formatGram(value) {
    return (Number(value) || 0).toFixed(4).replace(".", ",");
}

function formatPct(pct) {
    const num = Number(pct) || 0;
    const sign = num > 0 ? "+" : "";
    return `${sign}${num.toFixed(2).replace(".", ",")}%`;
}

function toDateOnly(raw) {
    if (!raw) return "";
    const str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    const d = new Date(str);
    return isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}

function formatTanggalSingkat(dateStr) {
    if (!dateStr) return "-";
    const [y, m, d] = dateStr.split("-").map(Number);
    const dateObj = new Date(Date.UTC(y, m - 1, d));
    return dateObj.toLocaleDateString("id-ID", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC"
    });
}

function getMondayDates(fromStr, untilStr) {
    const start = new Date(`${fromStr}T00:00:00Z`);
    const end = new Date(`${untilStr}T00:00:00Z`);
    const offsetToMonday = (8 - start.getUTCDay()) % 7;
    const cursor = new Date(start.getTime() + offsetToMonday * 24 * 60 * 60 * 1000);
    const mondays = [];

    while (cursor <= end) {
        mondays.push(cursor.toISOString().slice(0, 10));
        cursor.setUTCDate(cursor.getUTCDate() + 7);
    }
    return mondays;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchSupabase(supabaseUrl, supabaseKey, path) {
    const res = await fetch(`${supabaseUrl}/rest/v1/${path}`, {
        headers: {
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`
        }
    });
    const data = await res.json();
    if (!res.ok) {
        throw new Error(`Supabase error (${res.status}): ${JSON.stringify(data)}`);
    }
    return Array.isArray(data) ? data : [];
}

async function sendTelegramMessage(botToken, chatId, text) {
    const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: "HTML",
            disable_web_page_preview: true
        })
    });

    const tgData = await tgRes.json();
    if (!tgRes.ok || !tgData.ok) {
        throw new Error(`Telegram API error: ${tgData.description || JSON.stringify(tgData)}`);
    }
}

export default async function handler(req, res) {
    if (req.method !== "GET" && req.method !== "POST") {
        return res.status(405).json({ success: false, message: "Method not allowed" });
    }

    if (process.env.CRON_SECRET) {
        const authHeader = req.headers.authorization || "";
        const isCron = authHeader === `Bearer ${process.env.CRON_SECRET}`;
        const user = getSessionUser(req);
        const isAdmin = user && user.role === "admin";

        if (!isCron && !isAdmin) {
            return res.status(401).json({ success: false, message: "Unauthorized" });
        }
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    const supabaseKey = process.env.SUPABASE_KEY;
    const supabaseUrl =
        process.env.SUPABASE_URL || "https://zasjkgrmcvigblpyqsff.supabase.co";

    if (!botToken || !chatId || !supabaseKey) {
        return res.status(500).json({
            success: false,
            message: "Environment variables di Vercel belum lengkap"
        });
    }

    try {
        const [hargaRows, asetRows, investasiRows] = await Promise.all([
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "harga_emas?select=tanggal,harga_jual&order=tanggal.asc,id.asc&limit=1000"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "data_aset?select=tanggal_aset,total_modal,total_aset,jumlah_uang_aplikasi,untung_rugi&order=tanggal_aset.asc,id.asc&limit=1000"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "investasi?select=aset,biaya_pembelian,tanggal_beli&order=tanggal_beli.asc,id.asc&limit=1000"
            )
        ]);

        const host = req.headers.host || "das-gold-black.vercel.app";
        const mondays = getMondayDates(START_DATE, END_DATE);
        const sentDates = [];

        for (const targetDate of mondays) {
            const validHarga = hargaRows.filter((r) => toDateOnly(r.tanggal) <= targetDate);
            const latestHarga = validHarga[validHarga.length - 1] || hargaRows[0] || {};
            const hargaJual = Number(latestHarga.harga_jual) || 0;

            const validAset = asetRows.filter((r) => toDateOnly(r.tanggal_aset) <= targetDate);
            const latestAset = validAset[validAset.length - 1] || null;

            let totalAset = 0;
            let totalModal = 0;
            let nilaiAplikasi = 0;
            let untungRugi = 0;

            if (latestAset) {
                totalAset = Number(latestAset.total_aset) || 0;
                totalModal = Number(latestAset.total_modal) || 0;
                const exactMatch = toDateOnly(latestAset.tanggal_aset) === targetDate;

                if (exactMatch && latestAset.jumlah_uang_aplikasi != null) {
                    nilaiAplikasi = Number(latestAset.jumlah_uang_aplikasi);
                    untungRugi =
                        latestAset.untung_rugi != null
                            ? Number(latestAset.untung_rugi)
                            : nilaiAplikasi - totalModal;
                } else {
                    nilaiAplikasi = Math.round(totalAset * 100 * hargaJual);
                    untungRugi = nilaiAplikasi - totalModal;
                }
            } else {
                const pastBuys = investasiRows.filter(
                    (r) => toDateOnly(r.tanggal_beli) <= targetDate
                );
                totalAset = pastBuys.reduce((sum, r) => sum + (Number(r.aset) || 0), 0);
                totalModal = pastBuys.reduce(
                    (sum, r) => sum + (Number(r.biaya_pembelian) || 0),
                    0
                );
                nilaiAplikasi = Math.round(totalAset * 100 * hargaJual);
                untungRugi = nilaiAplikasi - totalModal;
            }

            if (totalAset <= 0 && totalModal <= 0) continue;

            const roiPct = totalModal > 0 ? (untungRugi / totalModal) * 100 : 0;
            const sevenDaysAgoStr = new Date(
                new Date(`${targetDate}T00:00:00Z`).getTime() - 7 * 24 * 60 * 60 * 1000
            )
                .toISOString()
                .slice(0, 10);

            const weeklyBuys = investasiRows.filter((r) => {
                const d = toDateOnly(r.tanggal_beli);
                return d && d > sevenDaysAgoStr && d <= targetDate;
            });
            const weeklyAddedGram = weeklyBuys.reduce(
                (sum, r) => sum + (Number(r.aset) || 0),
                0
            );

            const statusEmoji = untungRugi >= 0 ? "🟢" : "🔴";
            const lines = [
                `📊 <b>GoldDash</b> • ${formatTanggalSingkat(targetDate)}`,
                ``,
                `• Emas: <b>${formatGram(totalAset)} gr</b>`,
                `• Modal: ${formatRupiah(totalModal)}`,
                `• Aset: <b>${formatRupiah(nilaiAplikasi)}</b>`,
                `• Untung/Rugi: ${statusEmoji} <b>${formatRupiah(untungRugi, true)} (${formatPct(roiPct)})</b>`
            ];

            if (weeklyBuys.length > 0) {
                lines.push(
                    `• Minggu ini: <b>+${formatGram(weeklyAddedGram)} gr</b> (${weeklyBuys.length}x beli)`
                );
            }

            lines.push(``, `🔗 <a href="https://${host}/dashboard.html">Buka Dashboard</a>`);

            await sendTelegramMessage(botToken, chatId, lines.join("\n"));
            sentDates.push(targetDate);
            await sleep(350);
        }

        return res.status(200).json({
            success: true,
            total_sent: sentDates.length,
            dates: sentDates,
            message: `${sentDates.length} rekap mingguan Oktober-November berhasil dikirim ke Telegram`
        });
    } catch (err) {
        console.error("WEEKLY SUMMARY ERROR:", err);
        return res.status(500).json({
            success: false,
            message: err.message || "Gagal mengirim ringkasan mingguan"
        });
    }
}
