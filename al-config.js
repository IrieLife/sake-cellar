/* al-config.js — 公開ページ・管理画面の共通設定
   ここに書いてよいのは「公開してよい値」だけ（Project URL と sb_publishable_ キー）。
   sb_secret_ キーやパスワードは絶対に書かない。安全性は Supabase の RLS で守っている。 */
window.AL_CONFIG = {
  supabaseUrl: "https://rstcafeqhsbzwqxgyhhj.supabase.co",
  publishableKey: "sb_publishable_WjmgC9o1rG2RldjShZJX1w_uL1Hptnm",
  bucket: "photos",
  goatCounterCode: "irielife",
  adminStorageKey: "sake-cellar-admin-visitor",
  version: "20261219-v3",
};
