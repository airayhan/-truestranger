# TrueStranger 🇧🇩

বাংলাদেশের জন্য **ট্রাস্ট-স্কোরড, কিওয়ার্ড-ম্যাচড ও এফেমেরাল (জিরো মেসেজ স্টোরেজ)** অ্যানোনিমাস চ্যাট প্ল্যাটফর্ম।

## মূল ফিচারসমূহ
- **জিরো-ফ্রিকশন অ্যানোনিমাস আইডেন্টিটি + Recovery Key:** কোনো ইমেইল বা ফোন নম্বর ছাড়াই ট্রাস্ট স্কোর ও সেভ করা স্ট্রেঞ্জার সংরক্ষণ।
- **পুরো বাংলাদেশ + কিওয়ার্ড/ক্যাম্পাস ম্যাচিং:** `RU`, `RUET`, `RMC`, `DU`, `Developer`, `Marketing` বা যেকোনো কাস্টম কিওয়ার্ড + জেন্ডার ফিল্টার।
- **কথা বলার আগে প্রিভিউ পপআপ (Pre-Chat Card):** ম্যাচ হলেই কথা শুরুর আগে অপরজনের ট্যাগ, জেন্ডার, **Binance-স্টাইল ট্রাস্ট স্কোর** এবং জেন্ডার-রিপোর্ট ওয়ার্নিং দেখে `Accept` বা `Skip` করা যাবে।
- **Binance-স্টাইল ফিডব্যাক ও জেন্ডার রিপোর্ট:** অন্তত ৪টি মেসেজ বিনিময়ের পর 👍/👎 ফিডব্যাক, Fake Gender ও Harassment রিপোর্ট (ডুপ্লিকেট রেটিং ব্লকড + অটো-ব্যান)।
- **মিউচুয়াল "Save Stranger" (স্ট্রেঞ্জার কোড):** দুইজনেই টিক দিলে ইউনিক `STR-XXXX-XXXX` কোড আনলক হবে; পরে ওই কোড দিয়ে প্রাইভেট রুমে রিকানেক্ট বা যেকোনো সময় কোড Burn করা যাবে।
- **সিকিউরিটি:** মেসেজ শুধু সার্ভারের RAM-এ থাকে (চ্যাট শেষেই ডিলিট), লিংক ও ফোন নম্বর ব্লকার, অশালীন শব্দ ফিল্টার, রেট-লিমিটার, Helmet CSP।

## লোকালি চালানোর নিয়ম
```powershell
cd E:\TrueStranger
npm.cmd start
```
তারপর ব্রাউজারে ওপেন করো: `http://localhost:3000` (দুইটা আলাদা ব্রাউজার ট্যাব বা ইনকগনিটো উইন্ডো খুলে নিজেই লাইভ ম্যাচিং টেস্ট করতে পারবে!)

অটোমেটেড টেস্ট চালাতে:
```powershell
npm.cmd test
```

## ফ্রিতে অনলাইনে লঞ্চ করার নিয়ম (Render + Supabase Free Tier)
1. **Supabase Free Tier:**
   - [supabase.com](https://supabase.com)-এ একটি ফ্রি প্রজেক্ট খোলো।
   - SQL Editor-এ গিয়ে `supabase_schema.sql` ফাইলটির পুরো কোড রান করো।
   - `Project Settings → API` থেকে `Project URL` এবং `service_role` key কপি করো।
2. **GitHub + Render Free Tier:**
   - `E:\TrueStranger` ফোল্ডারটি তোমার GitHub-এ (Private বা Public repo) পুশ করো।
   - [render.com](https://render.com)-এ গিয়ে **New → Blueprint** (অথবা Web Service) সিলেক্ট করে তোমার repo কানেক্ট করো (`render.yaml` অটোমেটিক ডিটেক্ট হবে)।
   - Render-এর Environment Variables-এ `SUPABASE_URL` এবং `SUPABASE_SERVICE_ROLE_KEY` বসিয়ে Deploy করো।
   - ব্যস! তোমার `truestranger.onrender.com` লাইভ হয়ে যাবে।
