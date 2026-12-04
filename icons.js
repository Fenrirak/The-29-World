/* ===================== 29 World™ — icon set =====================
   Small inline SVG icons, colored via currentColor. Usage: ICONS.coin
====================================================================== */
const ICONS = {
  coin: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-coin" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><text x="12" y="16.5" font-size="11" font-weight="900" text-anchor="middle" fill="#000" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">$</text></mask></defs><g mask="url(#m-coin)"><circle cx="12" cy="12" r="9.5" fill="currentColor"/></g></svg>`,
  piggy: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-piggy" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="15" cy="10.2" r="1" fill="#000"/></mask></defs><g mask="url(#m-piggy)"><path d="M4 12c0-3.3 3.1-6 7-6 1 0 1.9.15 2.7.43L15.5 5l2 .3-.6 2.2c1.3 1 2.1 2.5 2.1 4.1v.2l1.8.9c.3.15.3.6-.1.7l-1.9.4c-.3 1.2-1 2.2-2 3v2a1 1 0 0 1-1 1h-1.3a1 1 0 0 1-1-.85l-.1-.6a10 10 0 0 1-2.6 0l-.1.6a1 1 0 0 1-1 .85H8.6a1 1 0 0 1-1-1v-1.8C5.9 15.9 4 14.1 4 12Z" fill="currentColor"/></g><path d="M2.5 12.5c0-.8.6-1.5 1.5-1.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`,
  briefcase: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-briefcase" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M3 13h18" stroke="#000" stroke-opacity=".25" stroke-width="1.4"/><rect x="10.5" y="12" width="3" height="2.4" rx=".5" fill="#000"/></mask></defs><g mask="url(#m-briefcase)"><rect x="3" y="8" width="18" height="12" rx="2" fill="currentColor"/><path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" stroke="currentColor" stroke-width="1.8"/></g></svg>`,
  chart: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 19V5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 19h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M6.5 16 10 11l3 3 4.5-6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="17.5" cy="7.5" r="1.6" fill="currentColor"/></svg>`,
  users: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8.5" cy="8" r="3" fill="currentColor"/><circle cx="16" cy="9" r="2.3" fill="currentColor" opacity=".7"/><path d="M2.8 19c.5-3 2.9-5 5.7-5s5.2 2 5.7 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/><path d="M15 14.5c2.2.3 3.9 2 4.3 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" opacity=".7"/></svg>`,
  bank: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 9.5 12 4l9 5.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><rect x="4.5" y="10.5" width="15" height="8" rx="1" fill="currentColor" opacity=".18"/><path d="M5.5 19h13M6.5 11v7.5M11 11v7.5M13 11v7.5M17.5 11v7.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  send: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-send" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M21 3 8.9 13.8" stroke="#000" stroke-opacity=".25" stroke-width="1.3"/></mask></defs><g mask="url(#m-send)"><path d="M21 3 2.5 10.4c-.7.3-.6 1.3.1 1.5l6.3 1.9 2 6.4c.2.7 1.2.8 1.5.1L21 3Z" fill="currentColor"/></g></svg>`,
  trophy: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" fill="currentColor"/><path d="M8 5H5a1 1 0 0 0-1 1v1c0 2 1.5 3.5 3.5 3.7M16 5h3a1 1 0 0 1 1 1v1c0 2-1.5 3.5-3.5 3.7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="M12 13v3M9 20h6M9.5 20c0-1.8.8-3 2.5-3s2.5 1.2 2.5 3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  building: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-building" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="6" y="10.5" width="1.6" height="1.6" fill="#000" opacity=".5"/><rect x="9" y="10.5" width="1.6" height="1.6" fill="#000" opacity=".5"/><rect x="6" y="14" width="1.6" height="1.6" fill="#000" opacity=".5"/><rect x="9" y="14" width="1.6" height="1.6" fill="#000" opacity=".5"/><rect x="15" y="6" width="1.4" height="1.4" fill="#000" opacity=".4"/><rect x="17.5" y="6" width="1.4" height="1.4" fill="#000" opacity=".4"/><rect x="15" y="9" width="1.4" height="1.4" fill="#000" opacity=".4"/><rect x="17.5" y="9" width="1.4" height="1.4" fill="#000" opacity=".4"/></mask></defs><g mask="url(#m-building)"><rect x="4" y="8" width="8" height="12" rx="1" fill="currentColor"/><rect x="13" y="3" width="7" height="17" rx="1" fill="currentColor" opacity=".65"/></g></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-plus" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M12 7.5v9M7.5 12h9" stroke="#000" stroke-width="2" stroke-linecap="round"/></mask></defs><g mask="url(#m-plus)"><circle cx="12" cy="12" r="10" fill="currentColor"/></g></svg>`,
  star: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 17l-5.2 2.8 1-5.9-4.3-4.2 5.9-.8L12 3.5Z" fill="currentColor"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-lock" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="15" r="1.4" fill="#000"/></mask></defs><g mask="url(#m-lock)"><rect x="5" y="10.5" width="14" height="9.5" rx="2" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" stroke="currentColor" stroke-width="1.9" fill="none"/></g></svg>`,
  key: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="9" r="4.2" fill="currentColor"/><path d="M11 12.2 19.5 20.7M16.5 17.2l2.2-2.2M13.6 14.3l2.2-2.2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" fill="none"/><path d="M14 8l4.5 4-4.5 4M18.3 12H9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  bell: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3.5c-2.6 0-4.4 2-4.4 4.6v3l-1.4 3h11.6l-1.4-3v-3c0-2.6-1.8-4.6-4.4-4.6Z" fill="currentColor"/><path d="M10 18.5a2 2 0 0 0 4 0" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  eye: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/></svg>`,
  eyeOff: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3.5 3.5l17 17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M9.9 5.7A10.7 10.7 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a15.8 15.8 0 0 1-3.4 4.2M6.6 6.9C4 8.7 2 12 2 12s3.6 6.5 10 6.5c1.3 0 2.5-.2 3.6-.7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.7 10a2.8 2.8 0 0 0 4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3.5" y="5" width="17" height="15" rx="2" fill="currentColor" opacity=".16" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 9.5h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><rect x="6.5" y="12" width="3" height="3" rx=".5" fill="currentColor"/><rect x="11" y="12" width="3" height="3" rx=".5" fill="currentColor" opacity=".6"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 7h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M9.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h2a1.5 1.5 0 0 1 1.5 1.5V7" stroke="currentColor" stroke-width="1.8"/><path d="M6.5 7l1 12.5A2 2 0 0 0 9.5 21h5a2 2 0 0 0 2-1.5L17.5 7" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 11v6M14 11v6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`,
  medal: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-medal" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="14" r="3.6" fill="#000" opacity=".25"/></mask></defs><g mask="url(#m-medal)"><path d="M8 3h8l-2.5 6h-3L8 3Z" fill="currentColor" opacity=".6"/><circle cx="12" cy="14" r="6.5" fill="currentColor"/></g></svg>`,
  repeat: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 4.5v4h-4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 12a8 8 0 0 1-13.7 5.7L4 15.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M4 19.5v-4h4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  idcard: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2.5" y="5" width="19" height="14" rx="2" fill="currentColor" opacity=".14" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="11.2" r="2.1" fill="currentColor"/><path d="M4.8 16c.5-1.6 1.7-2.4 3.2-2.4s2.7.8 3.2 2.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/><path d="M14.5 9.5h4M14.5 12.5h4M14.5 15.5h2.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>`,
  shield: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3.5 19 6v5.5c0 4.6-3 7.7-7 9-4-1.3-7-4.4-7-9V6l7-2.5Z" fill="currentColor"/></svg>`,
  cart: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 4h2l2.4 12.2A2 2 0 0 0 9.4 18h7.2a2 2 0 0 0 2-1.6L20 8H6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/><circle cx="10" cy="21" r="1.5" fill="currentColor"/><circle cx="17" cy="21" r="1.5" fill="currentColor"/></svg>`,
  house: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 11 12 4l8 7" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.5 10.5V19a1 1 0 0 0 1 1H9v-4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V20h2.5a1 1 0 0 0 1-1v-8.5" fill="currentColor" opacity=".2" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  dice: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-dice" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="8.3" cy="8.3" r="1.3" fill="#000"/><circle cx="15.7" cy="8.3" r="1.3" fill="#000"/><circle cx="8.3" cy="15.7" r="1.3" fill="#000"/><circle cx="15.7" cy="15.7" r="1.3" fill="#000"/><circle cx="12" cy="12" r="1.3" fill="#000"/></mask></defs><g mask="url(#m-dice)"><rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor"/></g></svg>`,
  car: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-car" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="7.5" cy="19.5" r="2.9" fill="#000"/><circle cx="16.5" cy="19.5" r="2.9" fill="#000"/><path d="M6 11.5h12" stroke="#000" stroke-width="1.3" stroke-opacity=".3"/></mask></defs><g mask="url(#m-car)"><path d="M4 15.5 5.6 10a2 2 0 0 1 1.9-1.4h9a2 2 0 0 1 1.9 1.4L20 15.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none"/><rect x="3" y="15" width="18" height="4.5" rx="1.5" fill="currentColor"/></g><circle cx="7.5" cy="19.5" r="2" fill="currentColor"/><circle cx="16.5" cy="19.5" r="2" fill="currentColor"/></svg>`,
  sprout: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4" y="18.4" width="16" height="3.2" rx="1.6" fill="currentColor"/><rect x="10.9" y="9.6" width="2.2" height="9.6" rx="1.1" fill="currentColor"/><path d="M11.4 14.2C11.4 9.4 8 7.3 3.6 7.7C3.5 12 6.6 14.7 11.4 14.2Z" fill="currentColor"/><path d="M12.6 11.6C12.6 6.2 15.8 3.2 20.8 3.5C21 8.6 17.6 12 12.6 11.6Z" fill="currentColor"/></svg>`,

  vault: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-vault" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="11" y="12.4" width="13" height="11.8" rx="3.6" fill="#000"/><rect x="13.2" y="8.6" width="8.6" height="6" rx="3.6" fill="#000"/><text x="9.4" y="14.3" font-size="10.5" font-weight="900" text-anchor="middle" fill="#000" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">$</text></mask></defs><g mask="url(#m-vault)"><circle cx="9.4" cy="9.4" r="8.2" fill="currentColor"/></g><path d="M15.2 14.4v-2.5a2.3 2.3 0 0 1 4.6 0v2.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path fill-rule="evenodd" clip-rule="evenodd" d="M14.6 13.9h5.8a2 2 0 0 1 2 2v4.4a2 2 0 0 1-2 2h-5.8a2 2 0 0 1-2-2v-4.4a2 2 0 0 1 2-2ZM17.5 16.6a1.3 1.3 0 0 0-.55 2.48v1.1h1.1v-1.1a1.3 1.3 0 0 0-.55-2.48Z" fill="currentColor"/></svg>`,
  handshake: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 11.5 6 8l3.3 2.4a1.6 1.6 0 0 1 0 2.6l-.4.3a1.4 1.4 0 0 0 1.9 2l1-.9M22 11.5 18 8l-4.8 3.5a1.6 1.6 0 0 0 0 2.6c.6.45 1.4.45 2 0l1.3-1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M9.2 13 11 14.6c.55.5 1.4.5 1.9 0" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/><rect x="2" y="10.5" width="4" height="7" rx="1" fill="currentColor"/><rect x="18" y="10.5" width="4" height="7" rx="1" fill="currentColor"/></svg>`,
  loan: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="14.6" cy="6.6" r="4.9" stroke="currentColor" stroke-width="1.7"/><path d="M16 5.2c-.3-.5-.8-.8-1.4-.8-.8 0-1.4.4-1.4 1 0 1.5 2.9.7 2.9 2.2 0 .6-.6 1.1-1.5 1.1-.7 0-1.3-.3-1.5-.8M14.6 3.4v1M14.6 8.7v1" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M2.5 15.3h2.6l3.1-1.4c.9-.4 1.9-.4 2.8 0l3.7 1.8c.9.4 1 1.6.2 2.1l-.3.2c-.5.3-1.1.3-1.6 0l-2-1.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="m12.9 18 4.3-2.1c.7-.4 1.5-.4 2.2 0l2.1 1.2-6.3 4.4c-.7.5-1.6.6-2.4.3L5.1 19.7H2.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  percent: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 19 19 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="7" cy="7" r="3" fill="currentColor"/><circle cx="17" cy="17" r="3" fill="currentColor"/></svg>`,
  cards: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-cards" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><text x="13.5" y="12.5" font-size="7.5" font-weight="900" text-anchor="middle" fill="#000" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">A</text></mask></defs><g mask="url(#m-cards)"><rect x="2.5" y="6" width="12" height="16" rx="1.6" transform="rotate(-8 8.5 14)" fill="currentColor" opacity=".55"/><rect x="7.5" y="4" width="12" height="16" rx="1.6" fill="currentColor"/></g></svg>`,
  kiwi: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-kiwi" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="17.7" cy="9.6" r=".95" fill="#000"/></mask></defs><g mask="url(#m-kiwi)"><ellipse cx="10.5" cy="12.5" rx="7.5" ry="5.8" fill="currentColor"/><circle cx="17" cy="10.2" r="2.7" fill="currentColor"/><path d="M19.2 11.2c1.6.9 2.8 2.4 3.4 4.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></g><path d="M9 17.8V21h1.8M13 17.8V21h1.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 15.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8Z" fill="currentColor"/><path d="M19.4 13.6a7.6 7.6 0 0 0 0-3.2l1.9-1.3-1.6-2.8-2.2.7a7.6 7.6 0 0 0-2.8-1.6L14.3 3h-4.6l-.4 2.4a7.6 7.6 0 0 0-2.8 1.6l-2.2-.7-1.6 2.8 1.9 1.3a7.6 7.6 0 0 0 0 3.2l-1.9 1.3 1.6 2.8 2.2-.7c.8.7 1.8 1.3 2.8 1.6l.4 2.4h4.6l.4-2.4a7.6 7.6 0 0 0 2.8-1.6l2.2.7 1.6-2.8-1.9-1.3Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="none" opacity=".85"/></svg>`,
  creditcard: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-creditcard" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="2.5" y="9" width="19" height="3" fill="#000" opacity=".85"/><rect x="5.5" y="14.5" width="5" height="1.8" rx=".9" fill="#000" opacity=".85"/></mask></defs><g mask="url(#m-creditcard)"><rect x="2.5" y="5.5" width="19" height="13" rx="2.5" fill="currentColor"/></g></svg>`,
  grid: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.8" fill="currentColor"/><rect x="13" y="3.5" width="7.5" height="7.5" rx="1.8" fill="currentColor" opacity=".7"/><rect x="3.5" y="13" width="7.5" height="7.5" rx="1.8" fill="currentColor" opacity=".7"/><rect x="13" y="13" width="7.5" height="7.5" rx="1.8" fill="currentColor"/></svg>`,
  wallet: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-wallet" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="14" y="10.5" width="7" height="4.5" rx="1.6" fill="#000" opacity=".9"/></mask></defs><g mask="url(#m-wallet)"><rect x="3" y="6" width="18" height="13" rx="2.5" fill="currentColor"/><path d="M3 9.5V7.5A2.5 2.5 0 0 1 5.5 5H16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></g><circle cx="16.6" cy="12.75" r="1" fill="currentColor"/></svg>`,
  tag: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7a1 1 0 0 1 .7.3l7.6 7.6a1 1 0 0 1 0 1.4l-7.7 7.7a1 1 0 0 1-1.4 0l-7.6-7.6a1 1 0 0 1-.3-.7z" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><circle cx="8.5" cy="8.5" r="1.6" fill="currentColor"/></svg>`,
  swap: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M5 8h13l-3.5-3.5M19 16H6l3.5 3.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  split: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M3 12h5M8 12c3 0 3-6 7-6h5M8 12c3 0 3 6 7 6h5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="m17.5 3.5 3 2.5-3 2.5M17.5 15.5l3 2.5-3 2.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-book" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M9 8h6M9 11.5h6" stroke="#000" stroke-width="1.6" stroke-linecap="round" opacity=".9"/></mask></defs><g mask="url(#m-book)"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5v-15Z" fill="currentColor"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3" stroke="currentColor" stroke-width="1.8" fill="none"/></g></svg>`,
  quiz: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4.5" y="4.5" width="15" height="17" rx="2.8" stroke="currentColor" stroke-width="1.8"/><rect x="8.4" y="2.4" width="7.2" height="4.2" rx="1.5" fill="currentColor"/><path d="m8 11.4 1.5 1.5 2.7-3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2 11.3h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="m8 16.9 1.5 1.5 2.7-3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.2 16.8h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  worksheet: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6.5 3h7.6L19 7.9V19.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3Z" fill="currentColor" opacity=".14"/><path d="M6.5 3h7.6L19 7.9V19.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 3.2V7a1 1 0 0 0 1 1h3.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 12.2h7M8.5 15.4h7M8.5 18.4h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  pin: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9 3.5h6l-.8 5.2 3.3 3.3v1.5h-11V12l3.3-3.3L9 3.5Z" fill="currentColor"/><path d="M12 13.5v7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  user: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4.5 20c.6-4 3.5-6.2 7.5-6.2s6.9 2.2 7.5 6.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>`,
  at: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-at" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><text x="12" y="16.4" font-size="12" font-weight="900" text-anchor="middle" fill="#000" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">@</text></mask></defs><g mask="url(#m-at)"><circle cx="12" cy="12" r="9.5" fill="currentColor"/></g></svg>`,
  mortarboard: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 4 2.5 9 12 14l9.5-5L12 4Z" fill="currentColor"/><path d="M6.5 11.8v4c0 1.6 2.5 3 5.5 3s5.5-1.4 5.5-3v-4" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round"/><path d="M21.5 9v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
  sparkle: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3c.6 4.6 2.4 6.4 7 7-4.6.6-6.4 2.4-7 7-.6-4.6-2.4-6.4-7-7 4.6-.6 6.4-2.4 7-7Z" fill="currentColor"/><path d="M19 15.5c.25 1.9 1 2.6 2.8 2.8-1.8.25-2.55 1-2.8 2.8-.25-1.8-1-2.55-2.8-2.8 1.8-.2 2.55-.9 2.8-2.8Z" fill="currentColor" opacity=".7"/></svg>`,
  bolt: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M13.5 2.5 5 13.5h5.8l-1.3 8L19 10h-6l.5-7.5Z" fill="currentColor"/></svg>`,
  hourglass: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="5.5" y="2.8" width="13" height="2.6" rx="1.3" fill="currentColor"/><rect x="5.5" y="18.6" width="13" height="2.6" rx="1.3" fill="currentColor"/><path d="M7.8 5.4h8.4c0 2.6-1.5 4.4-4.2 6.6-2.7-2.2-4.2-4-4.2-6.6Z" fill="currentColor" opacity=".35"/><path d="M7.8 18.6h8.4c0-2.6-1.5-4.4-4.2-6.6-2.7 2.2-4.2 4-4.2 6.6Z" fill="currentColor" opacity=".35"/><path d="M9.6 6.8h4.8c-.2 1.3-1 2.2-2.4 3.3-1.4-1.1-2.2-2-2.4-3.3Z" fill="currentColor"/><path d="M8.6 18.6c.5-1.7 1.6-2.7 3.4-3.7 1.8 1 2.9 2 3.4 3.7Z" fill="currentColor"/></svg>`,
  edit: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-edit" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M14.5 6l3.5 3.5" stroke="#000" stroke-width="1.6" stroke-linecap="round" opacity=".85"/></mask></defs><g mask="url(#m-edit)"><path d="M4 20l1-4.5L16.5 4a1.7 1.7 0 0 1 2.4 0l1.1 1.1a1.7 1.7 0 0 1 0 2.4L8.5 19 4 20Z" fill="currentColor"/></g></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-check" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M7.5 12.5l3 3 6-6.5" stroke="#000" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></mask></defs><g mask="url(#m-check)"><circle cx="12" cy="12" r="10" fill="currentColor"/></g></svg>`,
  note: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-note" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4" stroke="#000" stroke-width="1.6" stroke-linecap="round" opacity=".9"/></mask></defs><g mask="url(#m-note)"><rect x="5" y="3.5" width="14" height="17" rx="2" fill="currentColor"/></g></svg>`,
  target: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-target" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="12" r="5.8" fill="#000" opacity=".9"/></mask></defs><g mask="url(#m-target)"><circle cx="12" cy="12" r="9.5" fill="currentColor"/></g><circle cx="12" cy="12" r="2.6" fill="currentColor"/></svg>`,
  ticket: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-ticket" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M14 7.5v9" stroke="#000" stroke-width="1.4" stroke-dasharray="1.6 2" opacity=".85"/></mask></defs><g mask="url(#m-ticket)"><path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8Z" fill="currentColor"/></g></svg>`,
  history: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-history" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M12 7v5.2l3.4 2" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></mask></defs><g mask="url(#m-history)"><circle cx="12" cy="12" r="9.5" fill="currentColor"/></g></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 3.5v11M7.5 10.5l4.5 4.5 4.5-4.5M5 19.5h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>`,
  cashnote: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-cashnote-b" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="0.6" y="6.6" width="20.8" height="14.2" rx="3.2" fill="#000"/></mask><mask id="m-cashnote" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="11" cy="14.2" r="3.9" fill="#000"/><text x="11" y="16.7" font-size="6.6" font-weight="900" text-anchor="middle" fill="#fff" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">$</text><circle cx="4.9" cy="14.2" r=".95" fill="#000"/><circle cx="17.1" cy="14.2" r=".95" fill="#000"/></mask></defs><g mask="url(#m-cashnote-b)"><rect x="4.2" y="3.6" width="17.6" height="11.6" rx="2.3" fill="currentColor" opacity=".55"/></g><g mask="url(#m-cashnote)"><rect x="2" y="8" width="18" height="12" rx="2.3" fill="currentColor"/></g></svg>`,
  roulette: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-roulette" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><circle cx="12" cy="12" r="6.4" stroke="#000" stroke-width="3.4" stroke-dasharray="2.41 0.94" stroke-dashoffset="1.21"/><circle cx="12" cy="12" r="1" fill="#000"/><circle cx="16.6" cy="7.5" r="1.5" fill="#000"/><circle cx="16.6" cy="7.5" r="1" fill="#fff"/></mask></defs><g mask="url(#m-roulette)"><circle cx="12" cy="12" r="10" fill="currentColor"/></g></svg>`,
  clipboard: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-clipboard" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><rect x="8" y="1.6" width="8" height="5.4" rx="1.8" fill="#000"/><circle cx="8.8" cy="11" r="1" fill="#000"/><path d="M11.4 11h4.6" stroke="#000" stroke-width="1.6" stroke-linecap="round"/><circle cx="8.8" cy="14.6" r="1" fill="#000"/><path d="M11.4 14.6h4.6" stroke="#000" stroke-width="1.6" stroke-linecap="round"/><circle cx="8.8" cy="18.2" r="1" fill="#000"/><path d="M11.4 18.2h4.6" stroke="#000" stroke-width="1.6" stroke-linecap="round"/></mask></defs><g mask="url(#m-clipboard)"><rect x="4.5" y="4.2" width="15" height="17.6" rx="2.3" fill="currentColor"/></g><rect x="9.2" y="2.8" width="5.6" height="3.2" rx="1.1" fill="currentColor"/></svg>`,
  flag: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="4.6" y="3" width="2" height="18.5" rx="1" fill="currentColor"/><path d="M6.6 4.6c3.2-1.9 5.8 1.7 10.8-.3.7-.3 1.4.2 1.2.9l-1.5 4.9 1.5 4.6c.2.7-.5 1.2-1.1 1-5 1.9-7.6-1.6-10.9.3Z" fill="currentColor"/></svg>`,
  lifebuoy: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M19.34 5.66A9.7 9.7 0 0 1 19.34 18.34L15.18 14.74A4.2 4.2 0 0 0 15.18 9.26Z" fill="currentColor"/><path d="M18.34 19.34A9.7 9.7 0 0 1 5.66 19.34L9.26 15.18A4.2 4.2 0 0 0 14.74 15.18Z" fill="currentColor" opacity=".6"/><path d="M4.66 18.34A9.7 9.7 0 0 1 4.66 5.66L8.82 9.26A4.2 4.2 0 0 0 8.82 14.74Z" fill="currentColor"/><path d="M5.66 4.66A9.7 9.7 0 0 1 18.34 4.66L14.74 8.82A4.2 4.2 0 0 0 9.26 8.82Z" fill="currentColor" opacity=".6"/></svg>`,
  bag: `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><mask id="m-bag" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><text x="12" y="18.2" font-size="8.6" font-weight="900" text-anchor="middle" fill="#000" font-family="Trebuchet MS, 'T29 Heading Fallback', sans-serif">$</text></mask></defs><g mask="url(#m-bag)"><path d="M5.2 8.2h13.6a1.2 1.2 0 0 1 1.2 1.3l-.8 10a2.2 2.2 0 0 1-2.2 2H7a2.2 2.2 0 0 1-2.2-2l-.8-10a1.2 1.2 0 0 1 1.2-1.3Z" fill="currentColor"/></g><path d="M8.6 10.2V7.6a3.4 3.4 0 0 1 6.8 0v2.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`
};

// Wraps every password field on the page with a show/hide eye button.
// Safe to call on any page — does nothing if there are no password inputs.
function enablePasswordToggles() {
  document.querySelectorAll('input[type="password"]').forEach(input => {
    if (input.dataset.pwWired) return;
    input.dataset.pwWired = "1";

    const wrap = document.createElement("div");
    wrap.className = "pw-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pw-toggle";
    btn.setAttribute("aria-label", "Show password");
    btn.innerHTML = icon("eye", 18);
    wrap.appendChild(btn);

    btn.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.innerHTML = icon(showing ? "eye" : "eyeOff", 18);
      btn.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });
  });
}

let _iconUid = 0;
// Masks need document-unique ids, so each rendered copy gets its own suffix.
function svgFor(name) {
  if (!Object.prototype.hasOwnProperty.call(ICONS, name)) return "";
  const uid = ++_iconUid;
  return ICONS[name].replace(/(id="|url\(#)(m-[\w-]+)/g, (_, p, id) => p + id + "-" + uid);
}

function icon(name, size) {
  const s = size || 20;
  return `<span class="icon" style="width:${s}px;height:${s}px;display:inline-flex;">${svgFor(name)}</span>`;
}

// Fills every element with a data-icon attribute. Safe to call on pages
// without icon slots.
function paintIconSlots() {
  document.querySelectorAll("[data-icon]").forEach(el => {
    el.innerHTML = icon(el.getAttribute("data-icon"), el.getAttribute("data-icon-size") || 16);
  });
  fitTopbar();
}

/* ===================== Dynamic topbar fitting =====================
   Measures the topbar's real available width against what the nav
   actually needs at full size, then sets --navscale so it always fits on
   one line — instead of relying on fixed breakpoints. In portrait, CSS
   takes over instead (icon-only nav, allowed to wrap), so this leaves
   --navscale alone there. Runs on load, resize, and orientation change.
====================================================================== */
// One place for the fit limits. Phone = viewport 640px wide or less (same
// breakpoint style.css uses); everything wider (tablet, laptop, desktop, in
// either orientation) keeps labels AND icons.
function _tbCfg() { return { phoneMax: 640, min: 0.65, max: 1, squash: 0.7 }; }
function _isPhoneBar() { return window.matchMedia("(max-width: " + _tbCfg().phoneMax + "px)").matches; }

function fitTopbar() {
  _fitTopbarCore();
  guardTopbarOverflow();
  saveTopbarFit();
  _scheduleSidebarHint();
}

// Round DOWN to 3dp: toFixed() can round UP, which is enough to push the last
// button a fraction of a pixel past the edge.
function _ns(v) { return (Math.floor(v * 1000) / 1000).toFixed(3); }

// How many px the bar's content runs past its right edge (<= 0 means it fits).
function _topbarOverflow(tb) {
  const cs = getComputedStyle(tb);
  const limit = tb.getBoundingClientRect().left + tb.clientWidth - (parseFloat(cs.paddingRight) || 0);
  const actions = tb.querySelector(".topbar-actions") || tb.querySelector(".btn-logout");
  const aRight = actions ? actions.getBoundingClientRect().right : 0;
  return Math.max(tb.scrollWidth - tb.clientWidth, aRight - limit);
}

/* Last line of defence. The fit predicts widths from a measurement at full
   size; if that prediction comes up short (unusual font/text-zoom, a link
   added later, a very narrow window) this checks what was ACTUALLY laid out
   and escalates: shrink toward the smallest readable scale, then wrap the
   links onto a second line. Labels are never dropped on non-phones, and the
   bar never runs off the screen. */
function guardTopbarOverflow() {
  const tb = document.querySelector(".topbar");
  const nav = tb ? tb.querySelector("nav") : null;
  if (!nav) return;
  if (document.documentElement.classList.contains("sidebar-nav")) return;
  if (_isPhoneBar()) return;
  const cfg = _tbCfg();
  let over = _topbarOverflow(tb);
  if (over <= 1) return;
  let sc = parseFloat(tb.style.getPropertyValue("--navscale")) || 1;
  if (!tb.classList.contains("nav-wrap")) {
    for (let i = 0; i < 4 && over > 1 && sc > cfg.min; i++) {
      const natural = nav.scrollWidth || 1;
      const next = Math.max(cfg.min, sc * Math.max(0.5, (natural - over - 1) / natural));
      sc = Math.min(sc, next);
      tb.style.setProperty("--navscale", _ns(sc));
      over = _topbarOverflow(tb);
    }
    if (over <= 1) return;
    nav.classList.add("nav-tight");
    tb.classList.add("nav-wrap");
  }
  tb.style.setProperty("--navscale", _ns(cfg.min));
}

/* Remembers the last fit (scale, tight/icon-only mode, which role-based
   links and the bell are showing) per window width and signed-in user. A tiny
   inline script after the top bar on every page (topbar-boot) replays it
   BEFORE first paint, so the bar opens at its final size instead of starting
   at full size and re-shrinking each time something async arrives (icons,
   bell, teacher/KiwiSaver/casino links). */
const TOPBAR_FIT_KEY = "t29-topbar-fit";
function saveTopbarFit() {
  try {
    const topbar = document.querySelector(".topbar");
    const nav = topbar ? topbar.querySelector("nav") : null;
    const root = document.documentElement;
    if (!nav || root.classList.contains("sidebar-nav")) return;
    const sess = JSON.parse(sessionStorage.getItem("anw_session") || localStorage.getItem("anw_session") || "null");
    const u = sess && sess.username;
    if (!u) return;
    const k = window.innerWidth + (window.matchMedia("(orientation: portrait)").matches ? "p" : "l");
    let c = JSON.parse(localStorage.getItem(TOPBAR_FIT_KEY) || "null");
    if (!c || c.u !== u || !c.f) c = { u: u, f: {} };
    const sc = parseFloat(topbar.style.getPropertyValue("--navscale"));
    // Drop entries saved by older versions that replayed icon-only mode.
    Object.keys(c.f).forEach(x => { if (c.f[x] && c.f[x].i) delete c.f[x]; });
    delete c.f[k];
    c.f[k] = {
      s: isFinite(sc) ? sc : 0,
      t: nav.classList.contains("nav-tight") ? 1 : 0,
      i: nav.classList.contains("force-icons") ? 1 : 0,
      w: topbar.classList.contains("nav-wrap") ? 1 : 0,
      b: document.getElementById("notifBell") ? 1 : 0,
      c: ["role-teacher", "ks-on", "casino-on"].filter(x => root.classList.contains(x))
    };
    const keys = Object.keys(c.f);
    while (keys.length > 6) delete c.f[keys.shift()];
    localStorage.setItem(TOPBAR_FIT_KEY, JSON.stringify(c));
  } catch (e) { /* storage unavailable: just no pre-paint replay */ }
}

function _fitTopbarCore() {
  const topbar = document.querySelector(".topbar");
  const nav = topbar ? topbar.querySelector("nav") : null;
  if (!topbar || !nav) return;
  topbar.classList.remove("nav-wrap");

  // Sidebar navigation (see sidebar-nav.js/.css) lays the nav out
  // vertically with its own sizing — the horizontal width-fit logic
  // below doesn't apply and would just fight it.
  if (document.documentElement.classList.contains("sidebar-nav")) {
    topbar.style.removeProperty("--navscale");
    nav.classList.remove("force-icons", "nav-tight");
    return;
  }

  // Phones (<= 640px wide) are handled by CSS: icon-only + wrapping.
  if (_isPhoneBar()) {
    topbar.style.removeProperty("--navscale");
    nav.classList.remove("force-icons", "nav-tight");
    return;
  }

  const cfg = _tbCfg();
  // Reset to full size so we measure the nav's true "natural" width.
  topbar.style.setProperty("--navscale", "1");
  nav.classList.remove("force-icons", "nav-tight");
  void topbar.offsetWidth;

  const brand = topbar.querySelector(".brand");
  const actionsEl = topbar.querySelector(".topbar-actions") || topbar.querySelector(".btn-logout");
  const cs = getComputedStyle(topbar);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(cs.columnGap || cs.gap) || 0;
  const brandW = brand ? brand.getBoundingClientRect().width : 0;
  const actionsW = actionsEl ? actionsEl.getBoundingClientRect().width : 0;
  const avail = topbar.clientWidth - padX;
  // Size is chosen with the original, slightly generous-spacing formula (so
  // normal screens keep the size they always had, never scaled UP). A
  // stricter check using the true total width is only used to decide whether
  // a smaller size still fits on one line, so we never wrap needlessly.
  const availSized = avail - brandW - actionsW - gap * 2;
  const fixed = brandW + gap;
  const needed = nav.scrollWidth;
  if (!(needed > 0) || !(avail > 0)) return;
  const set = s => topbar.style.setProperty("--navscale", _ns(s));
  // Returns a scale >= cfg.min that fits one line for a nav of width n, or 0.
  const pick = n => {
    const sized = Math.min(cfg.max, availSized / n);
    if (sized >= cfg.min) return sized;
    if (avail / (n + fixed) >= cfg.min) return cfg.min;
    return 0;
  };

  // 1. One line with labels and normal spacing.
  let s = pick(needed);
  if (s) { set(s); return; }

  // 2. Trim padding/gaps (text stays readable), still one line.
  nav.classList.add("nav-tight");
  void nav.offsetWidth;
  const neededTight = nav.scrollWidth;
  s = pick(neededTight);
  if (s) { set(s); return; }

  // 3. Smallest readable text still doesn't fit one line: keep labels and
  //    icons, put the links on a second line (brand on the first).
  const wrapScale = Math.max(cfg.min, Math.min(1, avail / neededTight));
  topbar.classList.add("nav-wrap");
  set(wrapScale);
}

function debounce(fn, wait) {
  let t;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), wait);
  };
}

window.addEventListener("resize", debounce(fitTopbar, 100));
window.addEventListener("orientationchange", () => setTimeout(fitTopbar, 50));
window.addEventListener("load", fitTopbar);

// Re-check whenever the bar, its links or its buttons change size, not just on
// window resize: a scrollbar appearing, a link added or relabelled, the bell
// arriving. Defer layout writes until the next frame so browsers can finish
// delivering resize notifications for the current geometry.
if ("ResizeObserver" in window) {
  let _lastFitW = 0;
  const startTopbarWatch = () => {
    const tb = document.querySelector(".topbar");
    if (!tb) return;
    _lastFitW = tb.clientWidth;
    let fitFrame = null;
    const ro = new ResizeObserver(() => {
      const w = tb.clientWidth;
      if (w === _lastFitW && _topbarOverflow(tb) <= 1) return;
      _lastFitW = w;
      if (fitFrame !== null) return;
      fitFrame = requestAnimationFrame(() => {
        fitFrame = null;
        fitTopbar();
      });
    });
    ro.observe(tb);
    const nav = tb.querySelector("nav");
    if (nav) ro.observe(nav);
    const actions = tb.querySelector(".topbar-actions");
    if (actions) ro.observe(actions);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startTopbarWatch);
  else startTopbarWatch();
}

// Safety net for state replayed from the last visit: if the bell was reserved
// but never shows up (notifications unavailable for this user), release the
// reserved space; if the casino link was replayed as "on" but nothing has
// confirmed it, treat it as off. (If confirmation arrives later it is added.)
window.addEventListener("load", () => setTimeout(() => {
  const root = document.documentElement;
  let changed = false;
  if (root.classList.contains("nav-bell-pre") && !document.getElementById("notifBell")) {
    root.classList.remove("nav-bell-pre");
    changed = true;
  }
  if (root.classList.contains("casino-unverified")) {
    root.classList.remove("casino-unverified", "casino-on");
    changed = true;
  }
  if (changed) fitTopbar();
}, 6000));

/* ===================== Phone top bar: grouped dropdowns =====================
   On phones using the top bar (side menu switched off), the 15+ icons are
   replaced by a few group buttons — Money, Buy & sell, Life... — each
   opening a dropdown of its pages. The real links are wrapped in a
   .nav-group so everything that looks them up (module locks, labels)
   still finds them. Everywhere else the wrapper uses display:contents and
   its button is hidden, so the normal top bar and side menu look and
   behave exactly as before (see "Phone top bar dropdowns" in style.css).
============================================================================ */
const T29_NAV_GROUPS = [
  { label: "Money", hrefs: ["bank.html", "budget.html", "termdeposit.html", "kiwisaver.html", "loan.html", "market.html"] },
  { label: "Buy & sell", hrefs: ["store.html", "marketplace.html"] },
  { label: "Life", hrefs: ["jobs.html", "transport.html", "property.html", "insurance.html", "tax.html", "events.html", "life.html"] },
  { label: "Games", hrefs: ["gambling.html"] },
  { label: "Teacher", hrefs: ["quizzes.html", "reports.html", "worksheets.html"] }
];

function closeNavGroups(except) {
  document.querySelectorAll(".topbar .nav-group.open").forEach(g => {
    if (g === except) return;
    g.classList.remove("open");
    const b = g.querySelector(".nav-group-btn");
    if (b) b.setAttribute("aria-expanded", "false");
  });
}

function buildNavGroups() {
  const topbar = document.querySelector(".topbar");
  const nav = topbar ? topbar.querySelector("nav") : null;
  if (!nav || nav.querySelector(".nav-group")) return;
  const fileOf = a => (a.getAttribute("href") || "").split("/").pop().split("?")[0];

  T29_NAV_GROUPS.forEach(group => {
    const links = [...nav.querySelectorAll(":scope > a[href]")].filter(a => group.hrefs.includes(fileOf(a)));
    if (!links.length) return;
    const wrap = document.createElement("div");
    wrap.className = "nav-group";
    wrap.setAttribute("data-nav-group", group.label);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "nav-group-btn";
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = `<span>${group.label}</span><span class="nav-group-caret" aria-hidden="true"></span>`;
    const menu = document.createElement("div");
    menu.className = "nav-group-menu";
    nav.insertBefore(wrap, links[0]);
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    links.forEach(a => menu.appendChild(a));
    if (links.some(a => a.classList.contains("active"))) wrap.classList.add("has-active");

    btn.addEventListener("click", e => {
      e.stopPropagation();
      const opening = !wrap.classList.contains("open");
      closeNavGroups(wrap);
      if (opening) {
        // The menu is position:fixed (so the top bar's overflow can't clip
        // it), so place it just under the bar each time it opens.
        menu.style.top = Math.round(topbar.getBoundingClientRect().bottom + 4) + "px";
      }
      wrap.classList.toggle("open", opening);
      btn.setAttribute("aria-expanded", String(opening));
    });
  });

  document.addEventListener("click", e => {
    if (!e.target.closest || !e.target.closest(".nav-group")) closeNavGroups();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeNavGroups(); });
  // Phones fire resize/scroll just from the address bar sliding, so keep
  // an open menu pinned under the bar rather than closing it.
  const repin = () => {
    const open = nav.querySelector(".nav-group.open .nav-group-menu");
    if (open) open.style.top = Math.round(topbar.getBoundingClientRect().bottom + 4) + "px";
  };
  window.addEventListener("resize", repin);
  window.addEventListener("scroll", repin, { passive: true });
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", buildNavGroups);
else buildNavGroups();


/* ===================== Sidebar suggestion popup =====================
   When the top bar has had to wrap onto a second line, tighten its spacing,
   or shrink noticeably (non-phones only), a small card suggests the side
   menu. It waits for the layout to settle, appears at most once per visit
   ("Maybe later") and never again after "Don't show again". The switch itself
   lives in Settings, so the button opens the Settings popover.
==================================================================== */
function _topbarSquashed() {
  const tb = document.querySelector(".topbar");
  const nav = tb ? tb.querySelector("nav") : null;
  if (!nav || nav.offsetParent === null) return false;
  if (document.documentElement.classList.contains("sidebar-nav")) return false;
  if (_isPhoneBar()) return false;
  const sc = parseFloat(tb.style.getPropertyValue("--navscale")) || 1;
  return tb.classList.contains("nav-wrap") || nav.classList.contains("nav-tight") || sc < _tbCfg().squash;
}
function _sidebarHintSuppressed() {
  try {
    return localStorage.getItem("t29-sidebar-hint") === "never" || sessionStorage.getItem("t29-sidebar-hint") === "later";
  } catch (e) { return false; }
}
function hideSidebarHint() {
  const el = document.getElementById("sidebarHint");
  if (el) el.remove();
}
function _placeSidebarHint(el) {
  const tb = document.querySelector(".topbar");
  if (tb) el.style.top = Math.round(tb.getBoundingClientRect().bottom + 8) + "px";
}
function showSidebarHint() {
  const existing = document.getElementById("sidebarHint");
  if (existing) { _placeSidebarHint(existing); return; }
  const el = document.createElement("div");
  el.id = "sidebarHint";
  el.className = "sidebar-hint";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Navigation suggestion");
  el.innerHTML =
    '<div class="sidebar-hint-title">Top bar feeling cramped?</div>' +
    '<p>There are too many pages to fit comfortably across this screen width, so the top bar has to squeeze or wrap. ' +
    'The side menu lists every page in a roomy column down the left and frees up the top of your screen.</p>' +
    '<p>Turn on <strong>Sidebar Navigation</strong> in Settings to try it.</p>' +
    '<div class="sidebar-hint-actions">' +
      '<button type="button" class="sidebar-hint-primary" data-act="settings">Open settings</button>' +
      '<button type="button" class="sidebar-hint-secondary" data-act="later">Maybe later</button>' +
      '<button type="button" class="sidebar-hint-link" data-act="never">Don\'t show again</button>' +
    '</div>';
  el.addEventListener("click", e => {
    const b = e.target.closest ? e.target.closest("button[data-act]") : null;
    if (!b) return;
    const act = b.getAttribute("data-act");
    try {
      if (act === "never") localStorage.setItem("t29-sidebar-hint", "never");
      else sessionStorage.setItem("t29-sidebar-hint", "later");
    } catch (err) { /* storage unavailable: just hides for now */ }
    hideSidebarHint();
    if (act === "settings") {
      // Wait until this click has finished bubbling: Settings closes itself on any
      // outside click, so opening it mid-click made it flash open and shut again.
      // settings-menu.js is deferred, so retry briefly if it hasn't run yet.
      const openIt = tries => {
        if (typeof t29OpenSettings === "function" && t29OpenSettings({ spotlight: "sidebar" })) return;
        if (tries > 0) { setTimeout(() => openIt(tries - 1), 100); return; }
        const s = document.getElementById("settingsBtn");
        if (s) s.click();
      };
      setTimeout(() => openIt(10), 0);
    }
  });
  _placeSidebarHint(el);
  document.body.appendChild(el);
  if (!window._t29HintEsc) {
    window._t29HintEsc = true;
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || !document.getElementById("sidebarHint")) return;
      try { sessionStorage.setItem("t29-sidebar-hint", "later"); } catch (err) {}
      hideSidebarHint();
    });
  }
}
function _scheduleSidebarHint() {
  clearTimeout(window._t29HintTimer);
  window._t29HintTimer = setTimeout(() => {
    if (!_topbarSquashed()) { hideSidebarHint(); return; }
    if (_sidebarHintSuppressed()) return;
    showSidebarHint();
  }, 1500);
}
new MutationObserver(() => {
  if (document.documentElement.classList.contains("sidebar-nav")) hideSidebarHint();
}).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
