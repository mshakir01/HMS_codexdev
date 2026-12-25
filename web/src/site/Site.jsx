import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, qs } from '../lib/api.js';
import { applyBrand, DEFAULT_BRAND } from '../theme/theme.js';
import { Link, useRouter } from '../lib/router.jsx';
import { VerifyPage } from './Verify.jsx';
import { PortalPage } from './Portal.jsx';
import { pkr, ymd, addDays, fmtDay, initials } from '../lib/format.js';
import { Icon, ICONS } from '../components/ui.jsx';
import './site.css';
import { PlatformSite } from '../platform/Marketing.jsx';

/**
 * The public clinic website. Everything on it (name, colours, logo, banner, services, doctors,
 * hours, map, WhatsApp) comes from the clinic's settings, found from the address it's opened on.
 */
export function SiteApp() {
  const [state, setState] = useState({ loading: true });
  const { path } = useRouter();
  useEffect(() => {
    api.get('/public/site').then(
      (site) => {
        applyBrand(site.brand, { title: site.website.title });
        setMeta(site.website.description);
        setState({ site });
      },
      (e) => {
        applyBrand(DEFAULT_BRAND, { title: 'HMS' });
        setState({ status: e instanceof ApiError ? e.status : 0, message: e.message });
      },
    );
  }, []);
  if (state.loading) return <div className="app-loading">Loading…</div>;
  if (state.status === 404) return <PlatformSite />;
  if (state.status === 503) return <Unavailable message={state.message} />;
  if (state.status !== undefined) return <Unavailable title="Something went wrong" message="The website couldn’t load. Please refresh the page." retry />;
  const { site } = state;
  const verify = /^\/verify\/(lab|radiology)\/([A-Za-z0-9]{16,40})$/.exec(path);
  if (verify) return <VerifyPage site={site} kind={verify[1]} token={verify[2]} />;
  if (path === '/portal') return <PortalPage site={site} />;
  if (!site.website.enabled) return <ContactOnly site={site} />;
  return <Website site={site} />;
}

function setMeta(description) {
  let m = document.querySelector('meta[name="description"]');
  if (!m) document.head.append((m = Object.assign(document.createElement('meta'), { name: 'description' })));
  m.content = description || '';
}

function Website({ site }) {
  const [bookFor, setBookFor] = useState(null); // { doctorId?, treatmentId? }
  const book = (pre = {}) => {
    setBookFor({ ...pre, at: Date.now() });
    document.getElementById('book')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const { contact, website: w, profile } = site;
  const nav = [
    ['#services', 'Services', site.treatments.length],
    ['#doctors', 'Doctors', site.doctors.length],
    ['#visit', 'Hours & location', true],
    ['#contact', 'Contact', true],
  ].filter((x) => x[2]);
  return (
    <div className="site">
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="s-head">
        <div className="s-wrap s-headin">
          <a href="#top" className="s-brand" aria-label={`${site.clinic.name} home`}>
            {site.brand.logoUrl ? <img src={api.url(site.brand.logoUrl)} alt="" /> : <span className="mark">{initials(site.clinic.name).slice(0, 1)}</span>}
            <b>{site.clinic.name}</b>
          </a>
          <nav aria-label="Sections" className="s-nav">
            {nav.map(([h, l]) => (
              <a key={h} href={h}>
                {l}
              </a>
            ))}
          </nav>
          {site.portal && (
            <Link className="btn" to="/portal">
              My records
            </Link>
          )}
          {site.booking.open ? (
            <button className="btn pri" onClick={() => book()}>
              Book appointment
            </button>
          ) : contact.phones[0] ? (
            <a className="btn pri" href={`tel:${contact.phones[0].replace(/\s/g, '')}`}>
              Call to book
            </a>
          ) : null}
        </div>
      </header>
      <main id="main">
        <section className="s-hero" id="top">
          <div className="s-wrap s-herogrid">
            <div className="s-herotext">
              {profile.tagline && w.heading !== profile.tagline && <span className="s-eyebrow">{profile.tagline}</span>}
              <h1>{w.heading}</h1>
              {w.text && <p className="s-lead">{w.text}</p>}
              <div className="row" style={{ gap: 10 }}>
                {site.booking.open && (
                  <button className="btn pri s-big" onClick={() => book()}>
                    Book an appointment
                  </button>
                )}
                {contact.whatsappLink && (
                  <a className="btn s-big" href={contact.whatsappLink} target="_blank" rel="noopener noreferrer">
                    <Icon d={ICONS.whatsapp} /> WhatsApp us
                  </a>
                )}
              </div>
              {profile.ownerName && (
                <p className="s-owner">
                  <b>{profile.ownerName}</b>
                  {profile.ownerQualifications && ` · ${profile.ownerQualifications}`}
                </p>
              )}
            </div>
            <div className="s-heroart">
              {w.bannerUrl ? (
                <img src={api.url(w.bannerUrl)} alt="" />
              ) : (
                <div className="s-heropanel" aria-hidden="true">
                  {site.brand.logoUrl ? <img src={api.url(site.brand.logoUrl)} alt="" className="s-panellogo" /> : <span className="s-panelmark">{initials(site.clinic.name)}</span>}
                  <span>{site.hoursSummary}</span>
                </div>
              )}
            </div>
          </div>
        </section>

        {site.treatments.length > 0 && (
          <section className="s-sec" id="services" aria-labelledby="services-h">
            <div className="s-wrap">
              <h2 id="services-h">Services</h2>
              <div className="s-grid">
                {site.treatments.map((t) => (
                  <article key={t.id} className="s-card">
                    <span className="s-tag">{t.department || 'Service'}</span>
                    <h3>{t.name}</h3>
                    {t.description && <p>{t.description}</p>}
                    <div className="s-cardfoot">
                      <span className="meta">
                        {t.minutes} min{t.video ? ' · Video call' : ''}
                      </span>
                      {t.fee !== null && <b className="s-price">{pkr(t.fee)}</b>}
                    </div>
                    {site.booking.open && (
                      <button className="btn sm" onClick={() => book({ treatmentId: t.id })}>
                        Book this
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </div>
          </section>
        )}

        {site.doctors.length > 0 && (
          <section className="s-sec s-alt" id="doctors" aria-labelledby="doctors-h">
            <div className="s-wrap">
              <h2 id="doctors-h">Our doctors</h2>
              <div className="s-grid">
                {site.doctors.map((d) => (
                  <article key={d.id} className="s-card s-doc">
                    {d.photoUrl ? <img src={api.url(d.photoUrl)} alt={`Photo of ${d.name}`} className="s-photo" /> : <span className="s-photo s-initials">{initials(d.name.replace(/^Dr\.?\s*/, ''))}</span>}
                    <div>
                      <h3>{d.name}</h3>
                      <p className="s-role">
                        {[d.title, d.qualifications].filter(Boolean).join(' · ')}
                      </p>
                      {d.bio && <p>{d.bio}</p>}
                      <p className="meta">
                        <Icon d={ICONS.clock} size={14} /> {d.hoursSummary}
                      </p>
                      {d.onlineBooking && (
                        <button className="btn sm" onClick={() => book({ doctorId: d.id })}>
                          Book with {d.name.split(' ').slice(0, 2).join(' ')}
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </section>
        )}

        {site.booking.open && <Booking site={site} pre={bookFor} />}

        <section className="s-sec" id="visit" aria-labelledby="visit-h">
          <div className="s-wrap s-two">
            <div>
              <h2 id="visit-h">Hours & location</h2>
              <table className="s-hours">
                <tbody>
                  {[1, 2, 3, 4, 5, 6, 0].map((day) => {
                    const h = site.hours.filter((x) => x.day === day);
                    return (
                      <tr key={day} aria-current={new Date().getDay() === day ? 'date' : undefined}>
                        <th scope="row">{['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][day]}</th>
                        <td>{h.length ? h.map((x) => `${x.start}–${x.end}`).join(', ') : 'Closed'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {site.holidays.length > 0 && (
                <div className="s-holidays">
                  <b>Closed on</b>
                  <ul>
                    {site.holidays.map((h) => (
                      <li key={h.date}>
                        {fmtDay(h.date)} · {h.label}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {contact.address && (
                <p className="s-addr">
                  <Icon d={ICONS.pin} /> <span>{contact.address}</span>
                </p>
              )}
              {contact.mapLink && (
                <a className="btn sm" href={contact.mapLink} target="_blank" rel="noopener noreferrer">
                  Get directions
                </a>
              )}
            </div>
            {contact.mapEmbed && <iframe className="s-map" title={`Map to ${site.clinic.name}`} src={contact.mapEmbed} loading="lazy" referrerPolicy="no-referrer-when-downgrade" />}
          </div>
        </section>

        <section className="s-sec s-alt" id="contact" aria-labelledby="contact-h">
          <div className="s-wrap s-two">
            <div>
              <h2 id="contact-h">Contact</h2>
              <ul className="s-contact">
                {contact.phones.map((p) => (
                  <li key={p}>
                    <Icon d={ICONS.phone} /> <a href={`tel:${p.replace(/\s/g, '')}`}>{p}</a>
                  </li>
                ))}
                {contact.whatsapp && (
                  <li>
                    <Icon d={ICONS.whatsapp} />{' '}
                    <a href={contact.whatsappLink} target="_blank" rel="noopener noreferrer">
                      WhatsApp {contact.whatsapp}
                    </a>
                  </li>
                )}
                {contact.email && (
                  <li>
                    <Icon d={ICONS.mail} /> <a href={`mailto:${contact.email}`}>{contact.email}</a>
                  </li>
                )}
              </ul>
              <Socials social={contact.social} />
            </div>
            {site.contactForm && <ContactForm />}
          </div>
        </section>
      </main>
      <footer className="s-foot">
        <div className="s-wrap s-footin">
          <span>
            © {new Date().getFullYear()} {site.clinic.name}
          </span>
          <Link to="/login" className="s-staff">
            Staff sign in
          </Link>
        </div>
      </footer>
      {contact.whatsappLink && (
        <a className="s-wa" href={contact.whatsappLink} target="_blank" rel="noopener noreferrer" aria-label="Chat on WhatsApp">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
            <path fill="currentColor" d="M16 3a13 13 0 0 0-11.2 19.6L3 29l6.6-1.7A13 13 0 1 0 16 3zm0 23.7c-2 0-4-.6-5.7-1.6l-.4-.2-3.9 1 1-3.8-.3-.4A10.7 10.7 0 1 1 16 26.7zm5.9-8c-.3-.2-1.9-.9-2.2-1-.3-.1-.5-.2-.7.2l-1 1.2c-.2.2-.4.2-.7.1-.3-.2-1.4-.5-2.6-1.6-1-.9-1.6-1.9-1.8-2.2-.2-.3 0-.5.1-.7l.5-.6.3-.5c.1-.2 0-.4 0-.6l-1-2.4c-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.3-1.2 1.2-1.2 2.9s1.2 3.4 1.4 3.6c.2.2 2.4 3.6 5.8 5 .8.4 1.4.6 1.9.7.8.3 1.5.2 2.1.1.6-.1 1.9-.8 2.2-1.5.3-.7.3-1.4.2-1.5-.1-.2-.3-.2-.6-.4z" />
          </svg>
          <span>Chat on WhatsApp</span>
        </a>
      )}
    </div>
  );
}

function Socials({ social }) {
  const items = [
    ['facebook', 'Facebook'],
    ['instagram', 'Instagram'],
    ['tiktok', 'TikTok'],
    ['youtube', 'YouTube'],
  ].filter(([k]) => social[k]);
  if (!items.length) return null;
  return (
    <div className="row s-social" style={{ gap: 8 }}>
      {items.map(([k, l]) => (
        <a key={k} className="btn sm" href={social[k]} target="_blank" rel="noopener noreferrer">
          {l}
        </a>
      ))}
    </div>
  );
}

/* ---------------- Online booking ---------------- */
function Booking({ site, pre }) {
  const [v, setV] = useState({ treatmentId: '', doctorId: '', date: '', time: '', name: '', phone: '', message: '', company: '' });
  const [free, setFree] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  useEffect(() => {
    if (pre) setV((x) => ({ ...x, ...('treatmentId' in pre ? { treatmentId: pre.treatmentId } : {}), ...('doctorId' in pre ? { doctorId: pre.doctorId } : {}), time: '' }));
  }, [pre?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const bookable = site.doctors.filter((d) => d.onlineBooking);
  const doctors = bookable.filter((d) => !v.treatmentId || !d.treatments.length || d.treatments.includes(v.treatmentId));
  const treatments = site.treatments.filter((t) => !v.doctorId || (() => { const d = bookable.find((x) => x.id === v.doctorId); return !d?.treatments.length || d.treatments.includes(t.id); })());
  const doctor = bookable.find((d) => d.id === v.doctorId);
  const holidays = new Set(site.holidays.map((h) => h.date));
  const dates = useMemo(() => {
    if (!doctor) return [];
    const out = [];
    for (let i = 0; out.length < 10 && i < 28; i++) {
      const d = addDays(ymd(), i);
      if (doctor.days.includes(new Date(`${d}T00:00:00`).getDay()) && !holidays.has(d)) out.push(d);
    }
    return out;
  }, [doctor?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!v.doctorId || !v.date) return setFree(null);
    let live = true;
    setFree(null);
    api.get(`/public/free${qs({ doctor: v.doctorId, date: v.date })}`).then(
      (r) => live && setFree(r.free),
      () => live && setFree([]),
    );
    return () => {
      live = false;
    };
  }, [v.doctorId, v.date]);

  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    const errs = {};
    if (!v.treatmentId) errs.treatmentId = 'Choose a service';
    if (!v.doctorId) errs.doctorId = 'Choose a doctor';
    if (!v.date || !v.time) errs.time = 'Choose a day and time';
    if (v.name.trim().length < 2) errs.name = 'Enter your full name';
    if (!/^(\+92|0092|92|0)?3\d{9}$/.test(v.phone.replace(/[^\d+]/g, ''))) errs.phone = 'Enter a mobile number like 0300 1234567';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      setDone(await api.post('/public/booking-requests', v));
    } catch (err) {
      setErrors({ ...err.fields, form: err.message });
      if (err.status === 409) setV((x) => ({ ...x, time: '' }));
    }
    setBusy(false);
  };

  return (
    <section className="s-sec s-book" id="book" aria-labelledby="book-h">
      <div className="s-wrap">
        <h2 id="book-h">Book an appointment</h2>
        {done ? (
          <div className="s-card s-done" role="status">
            <h3>Request sent · {done.ref}</h3>
            <p>
              Thank you. {site.clinic.name} will confirm your appointment{site.contact.whatsapp ? ' on WhatsApp or by phone' : ' by phone'} shortly. Keep your reference <b>{done.ref}</b>.
            </p>
            <button className="btn" onClick={() => (setDone(null), setV({ treatmentId: '', doctorId: '', date: '', time: '', name: '', phone: '', message: '', company: '' }))}>
              Book another
            </button>
          </div>
        ) : (
          <form className="s-card s-form" onSubmit={submit} noValidate>
            <div className="s-steps">
              <label className="field">
                1. Service
                <select className="in" value={v.treatmentId} onChange={(e) => setV((x) => ({ ...x, treatmentId: e.target.value, time: '' }))} aria-invalid={Boolean(errors.treatmentId) || undefined}>
                  <option value="">Choose a service</option>
                  {treatments.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.fee !== null ? ` · ${pkr(t.fee)}` : ''}
                    </option>
                  ))}
                </select>
                {errors.treatmentId && <span className="err">{errors.treatmentId}</span>}
              </label>
              <label className="field">
                2. Doctor
                <select className="in" value={v.doctorId} onChange={(e) => setV((x) => ({ ...x, doctorId: e.target.value, date: '', time: '' }))} aria-invalid={Boolean(errors.doctorId) || undefined}>
                  <option value="">Choose a doctor</option>
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                      {d.title ? ` · ${d.title}` : ''}
                    </option>
                  ))}
                </select>
                {errors.doctorId && <span className="err">{errors.doctorId}</span>}
              </label>
            </div>
            {doctor && (
              <fieldset className="s-fs">
                <legend>3. Day</legend>
                <div className="chips">
                  {dates.map((d) => (
                    <button type="button" key={d} className="chip" aria-pressed={v.date === d} onClick={() => setV((x) => ({ ...x, date: d, time: '' }))}>
                      {new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short' })}
                      <b>{new Date(`${d}T00:00:00`).getDate()}</b>
                    </button>
                  ))}
                </div>
              </fieldset>
            )}
            {v.date && (
              <fieldset className="s-fs">
                <legend>4. Time</legend>
                {free === null ? (
                  <span className="meta">Checking free times…</span>
                ) : free.length ? (
                  <div className="s-times">
                    {free.map((t) => (
                      <button type="button" key={t} className="chip" aria-pressed={v.time === t} onClick={() => setV((x) => ({ ...x, time: t }))}>
                        {t}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className="meta">No free times left that day. Try another day.</span>
                )}
                {errors.time && <span className="err">{errors.time}</span>}
              </fieldset>
            )}
            <div className="s-steps">
              <label className="field">
                Your full name
                <input className="in" value={v.name} onChange={set('name')} autoComplete="name" aria-invalid={Boolean(errors.name) || undefined} />
                {errors.name && <span className="err">{errors.name}</span>}
              </label>
              <label className="field">
                Mobile number
                <input className="in" type="tel" value={v.phone} onChange={set('phone')} autoComplete="tel" placeholder="0300 1234567" aria-invalid={Boolean(errors.phone) || undefined} />
                {errors.phone && <span className="err">{errors.phone}</span>}
              </label>
            </div>
            <label className="field">
              Anything we should know? (optional)
              <textarea className="in" rows={2} value={v.message} onChange={set('message')} maxLength={1000} />
            </label>
            <input className="hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={v.company} onChange={set('company')} name="company" />
            {errors.form && (
              <div className="banner err" role="alert">
                {errors.form}
              </div>
            )}
            <button className="btn pri s-big" disabled={busy}>
              {busy ? 'Sending…' : v.time ? `Request ${fmtDay(v.date)} at ${v.time}` : 'Request appointment'}
            </button>
            <p className="note">This is a request. The clinic confirms it before it’s booked.</p>
          </form>
        )}
      </div>
    </section>
  );
}

function ContactForm() {
  const [v, setV] = useState({ name: '', phone: '', email: '', subject: '', body: '', company: '' });
  const [errors, setErrors] = useState({});
  const [sent, setSent] = useState(false);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    const errs = {};
    if (v.name.trim().length < 2) errs.name = 'Enter your name';
    if (!v.phone && !v.email) errs.phone = 'Give a phone number or email so we can reply';
    if (v.body.trim().length < 5) errs.body = 'Write a short message';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await api.post('/public/messages', { ...v, phone: v.phone || undefined });
      setSent(true);
    } catch (err) {
      setErrors({ ...err.fields, form: err.message });
    }
  };
  if (sent)
    return (
      <div className="s-card" role="status">
        <h3>Message sent</h3>
        <p>Thank you. We’ll reply as soon as we can.</p>
      </div>
    );
  return (
    <form className="s-card s-form" onSubmit={submit} noValidate>
      <h3>Send a message</h3>
      <label className="field">
        Name
        <input className="in" value={v.name} onChange={set('name')} autoComplete="name" />
        {errors.name && <span className="err">{errors.name}</span>}
      </label>
      <div className="s-steps">
        <label className="field">
          Mobile number
          <input className="in" type="tel" value={v.phone} onChange={set('phone')} autoComplete="tel" />
          {errors.phone && <span className="err">{errors.phone}</span>}
        </label>
        <label className="field">
          Email
          <input className="in" type="email" value={v.email} onChange={set('email')} autoComplete="email" />
          {errors.email && <span className="err">{errors.email}</span>}
        </label>
      </div>
      <label className="field">
        Message
        <textarea className="in" rows={4} value={v.body} onChange={set('body')} />
        {errors.body && <span className="err">{errors.body}</span>}
      </label>
      <input className="hp" tabIndex={-1} autoComplete="off" aria-hidden="true" value={v.company} onChange={set('company')} name="company" />
      {errors.form && <div className="banner err">{errors.form}</div>}
      <button className="btn pri">Send message</button>
    </form>
  );
}

function ContactOnly({ site }) {
  const c = site.contact;
  return (
    <div className="site s-min">
      <div className="s-card">
        <h1>{site.clinic.name}</h1>
        <p>Our website is being updated. You can reach us here:</p>
        <ul className="s-contact">
          {c.phones.map((p) => (
            <li key={p}>
              <a href={`tel:${p.replace(/\s/g, '')}`}>{p}</a>
            </li>
          ))}
          {c.whatsappLink && (
            <li>
              <a href={c.whatsappLink}>WhatsApp {c.whatsapp}</a>
            </li>
          )}
          {c.address && <li>{c.address}</li>}
        </ul>
      </div>
    </div>
  );
}

function Unavailable({ title = 'Temporarily unavailable', message, retry }) {
  return (
    <div className="site s-min">
      <div className="s-card">
        <h1>{title}</h1>
        <p>{message || 'This website can’t be shown right now. Please try again later.'}</p>
        {retry && (
          <button className="btn pri" style={{ alignSelf: 'flex-start' }} onClick={() => location.reload()}>
            Refresh
          </button>
        )}
      </div>
    </div>
  );
}

