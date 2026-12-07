const i18n = {
    en: { 
        lang: "Select Language", guide: "3 Steps to Play", g1: "① Click Ready to bet.", g2: "② Watch the multiplier rise!", g3: "③ Cash out before explosion!", 
        demo: "Play Demo", real: "Play Real", login: "Login", reg: "Register", user: "Username", pass: "Password", 
        wait: "Waiting for players...", wait_sub: "👉 Click the green button to join", ready: "Ready to Bet", 
        wait_start: "Seated, waiting to start...", countdown: "Get Ready!", 
        running: "🚨 CASH OUT before it explodes!", running_sub: "Click the gold button to secure your win!",
        escaped: "✅ Escaped! Waiting for explosion...", watching: "👀 Watching, wait for next round",
        boom: "BOOM! 💥", boom_sub: "You missed! Capital lost!", boom_sub_out: "You survived the explosion!",
        boost: "x Boost", back: "Back", bal: "Balance", profit: "Profit", deposit: "Deposit (TG)", withdraw: "Withdraw (TRC20)",
        submit: "Submit Request", agent: "Apply Agent (TG)", tg: "Contact TG Support", 
        tip_u: "Please enter Username and Password!", low_bal: "Insufficient Balance!", 
        withdraw_placeholder: "TRC20 Address (T...)", amount_placeholder: "Amount"
    },
    zh: { 
        lang: "选择语言", guide: "3步学会立刻撤离", g1: "① 点击准备扣除底注。", g2: "② 看倍率狂飙！", g3: "③ 爆炸前点击撤离落袋为安！", 
        demo: "免费试玩", real: "真实游戏", login: "登录", reg: "注册", user: "用户名", pass: "密码", 
        wait: "等待玩家下注...", wait_sub: "👉 点击下方绿色按钮准备入座", ready: "准备下注", 
        wait_start: "已入座，等待开始...", countdown: "准备起飞！", 
        running: "🚨 赶在爆炸前点击下方【立即撤离】！", running_sub: "点击下方金色大按钮保住收益！",
        escaped: "✅ 已安全撤离，坐等爆炸！", watching: "👀 未下注，观战中",
        boom: "BOOM! 💥", boom_sub: "您未能及时撤离，本金已损失！", boom_sub_out: "您已成功逃离爆炸！",
        boost: "倍加倍", back: "返回", bal: "本金余额", profit: "可提现盈利", deposit: "充值 (TG客服)", withdraw: "申请提现 (仅限盈利)",
        submit: "提交申请", agent: "申请代理 (TG)", tg: "联系TG客服", 
        tip_u: "请输入用户名和密码！", low_bal: "余额不足！",
        withdraw_placeholder: "TRC20 收款地址 (T...)", amount_placeholder: "提现金额"
    }
};
let currentLang = localStorage.getItem('lang') || 'zh';

function applyLang() {
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (i18n[currentLang][key]) el.innerText = i18n[currentLang][key];
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const key = el.getAttribute('data-i18n-placeholder');
        if (i18n[currentLang][key]) el.placeholder = i18n[currentLang][key];
    });
}
function setLang(l) { currentLang = l; localStorage.setItem('lang', l); applyLang(); }
window.addEventListener('DOMContentLoaded', applyLang);

function showToast(msg, isError = false) {
    let t = document.getElementById('custom-toast');
    if(!t) { t = document.createElement('div'); t.id = 'custom-toast'; document.body.appendChild(t); }
    t.innerText = msg;
    t.className = 'custom-toast show ' + (isError ? 'toast-error' : '');
    setTimeout(() => { t.className = 'custom-toast'; }, 3000);
}
async function api(path, method = 'GET', body = null) {
    const opt = { method, headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + localStorage.getItem('token') } };
    if (body) opt.body = JSON.stringify(body);
    const res = await fetch('/api' + path, opt);
    return await res.json();
}
function tgJump() { window.open('https://t.me/YourSupportBot', '_blank'); }