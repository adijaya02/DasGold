import { getSessionUser } from "./lib/auth.js";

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

    if (!botToken || !chatId) {
        return res.status(500).json({
            success: false,
            message: "TELEGRAM_BOT_TOKEN atau TELEGRAM_CHAT_ID belum diatur di Vercel"
        });
    }

    if (!supabaseKey) {
        return res.status(500).json({
            success: false,
            message: "SUPABASE_KEY belum diatur di Vercel"
        });
    }

    try {
        const [hargaRows, asetRows, investasiRows] = await Promise.all([
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "harga_emas?select=tanggal,harga_jual&order=tanggal.desc,id.desc&limit=1"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "data_aset?select=tanggal_aset,total_modal,total_aset,jumlah_uang_aplikasi,untung_rugi&order=tanggal_aset.desc,id.desc&limit=1"
            ),
            fetchSupabase(
                supabaseUrl,
                supabaseKey,
                "investasi?select=aset,tanggal_beli&order=tanggal_beli.desc,id.desc&limit=50"
            )
        ]);

        if (asetRows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Belum ada data portofolio di database"
            });
        }

        const latestHarga = hargaRows[0] || {};
        const latestAset = asetRows[0] || {};

        const tglHarga = toDateOnly(latestHarga.tanggal);
        const tglAset = toDateOnly(latestAset.tanggal_aset);
        const latestDate = tglHarga >= tglAset ? tglHarga : tglAset;

        const hargaJualNow = Number(latestHarga.harga_jual) || 0;
        const totalAset = Number(latestAset.total_aset) || 0;
        const totalModal = Number(latestAset.total_modal) || 0;
        const nilaiAplikasi =
            latestAset.jumlah_uang_aplikasi !== null && latestAset.jumlah_uang_aplikasi !== undefined
                ? Number(latestAset.jumlah_uang_aplikasi)
                : Math.round(totalAset * 100 * hargaJualNow);
        const untungRugi =
            latestAset.untung_rugi !== null && latestAset.untung_rugi !== undefined
                ? Number(latestAset.untung_rugi)
                : nilaiAplikasi - totalModal;
        const roiPct = totalModal > 0 ? (untungRugi / totalModal) * 100 : 0;

        // Cek pembelian baru dalam 7 hari terakhir
        const refDateObj = latestDate ? new Date(`${latestDate}T00:00:00Z`) : new Date();
        const sevenDaysAgoStr = new Date(
            refDateObj.getTime() - 7 * 24 * 60 * 60 * 1000
        )
            .toISOString()
            .slice(0, 10);

        const weeklyBuys = investasiRows.filter((r) => {
            const d = toDateOnly(r.tanggal_beli);
            return d && d > sevenDaysAgoStr;
        });

        const weeklyAddedGram = weeklyBuys.reduce(
            (sum, r) => sum + (Number(r.aset) || 0),
            0
        );

        const statusEmoji = untungRugi >= 0 ? "🟢" : "🔴";
        const host = req.headers.host || "das-gold-black.vercel.app";

        const lines = [
            `📊 <b>GoldDash</b> • ${formatTanggalSingkat(latestDate)}`,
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

        const tgRes = await fetch(
            `https://api.telegram.org/bot${botToken}/sendMessage`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    chat_id: chatId,
                    text: lines.join("\n"),
                    parse_mode: "HTML",
                    disable_web_page_preview: true
                })
            }
        );

        const tgData = await tgRes.json();
        if (!tgRes.ok || !tgData.ok) {
            throw new Error(
                `Telegram API error: ${tgData.description || JSON.stringify(tgData)}`
            );
        }

        return res.status(200).json({
            success: true,
            message: "Notifikasi ringkasan mingguan berhasil dikirim ke Telegram"
        });
    } catch (err) {
        console.error("WEEKLY SUMMARY ERROR:", err);
        return res.status(500).json({
            success: false,
            message: err.message || "Gagal mengirim ringkasan mingguan"
        });
    }
}
