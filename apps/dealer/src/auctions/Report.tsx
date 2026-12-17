import type { DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { day, named } from '@trust-drive/partners-kit/format';
import { historyLine } from '@trust-drive/partners-kit/history';
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useLang } from '../shared/i18n';
import { colors, Line, styles } from '../shared/ui';

/** A part of the car's page: the whole width, with a line above it. */
function Section({ children }: { children: ReactNode }) {
  return <View style={{ gap: 10, padding: 16, borderTopWidth: 1, borderTopColor: colors.line }}>{children}</View>;
}

/** The inspection report, with the server's codes written out in the dealer's language. */
export function Report({ report, info }: { report: NonNullable<DealerAuctionView['report']>; info: DealerVehicleInfoView | null }) {
  const { t } = useLang();
  const r = t.auction.report;
  const damages = info?.report?.damages ?? [];
  const tyres = info?.report?.tyres ?? [];
  const look = (score: number) => (score >= 7 ? { backgroundColor: colors.greenLight, color: colors.greenDark } : score >= 4 ? { backgroundColor: colors.amberLight, color: colors.amber } : { backgroundColor: colors.redLight, color: colors.red });
  return (
    <Section>
      <Text style={styles.h2}>{r.title}</Text>
      {report.red_flags.length > 0 && (
        <View style={{ borderRadius: 12, padding: 12, backgroundColor: colors.redLight, gap: 4 }}>
          <Text style={[styles.bold, { color: colors.red }]}>{r.problems}</Text>
          {report.red_flags.map((code) => (
            <Text key={code} style={{ color: colors.red, fontSize: 16 }}>
              • {named(r.flags, code)}
            </Text>
          ))}
        </View>
      )}
      {report.sections.map((s) => (
        <View key={s.code} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={[styles.text, { flex: 1 }]}>{r.sections[s.code] ?? s.label}</Text>
          <Text style={[{ fontSize: 16, fontWeight: '800', borderRadius: 8, overflow: 'hidden', paddingHorizontal: 8, paddingVertical: 3 }, look(s.score)]}>{s.score.toFixed(1)}</Text>
        </View>
      ))}
      {damages.length > 0 && <Text style={styles.bold}>{r.damages}</Text>}
      {damages.map((d, i) => (
        <Line key={i} label={named(r.panel, d.panel)} value={`${named(r.damage, d.type)}, ${named(r.severity, d.severity)}`} />
      ))}
      {tyres.length > 0 && <Text style={styles.bold}>{r.tyres}</Text>}
      {tyres.map((x) => (
        <Line key={x.position} label={named(r.tyre, x.position)} value={x.tread_mm !== null ? r.mm(x.tread_mm) : r.noDepth} />
      ))}
      {info?.report?.notes && (
        <>
          <Text style={styles.bold}>{r.notes}</Text>
          <Text style={styles.text}>{info.report.notes}</Text>
        </>
      )}
    </Section>
  );
}

/** Fines, ownership, insurance, loan and the car's history. */
export function Papers({ info }: { info: DealerVehicleInfoView }) {
  const { t } = useLang();
  const p = t.auction.papers;
  const c = info.challan;
  const reg = info.registration;
  const challans = !c ? p.notChecked : c.status === 'clear' ? p.noChallans : c.status === 'pending' ? p.challansPending(c.count, formatINR(c.total_paise)) : p.notDone;
  return (
    <Section>
      <Text style={styles.h2}>{p.title}</Text>
      <Line label={p.challans} value={challans} />
      <Line label={p.owner} value={reg?.owner_serial != null ? String(reg.owner_serial) : p.notChecked} />
      <Line label={p.insurance} value={reg?.insurance_valid_until ? day(reg.insurance_valid_until, t) : p.notChecked} />
      <Line label={p.loan} value={reg ? (reg.hypothecated ? p.loanYes : p.loanNo) : p.notChecked} />
      <Line label={p.service} value={info.service_history.known ? p.onFile : p.notOnFile} />
      {info.history.length > 0 && <Text style={styles.bold}>{p.timeline}</Text>}
      {info.history.map((h, i) => {
        const line = historyLine(h, t);
        return (
          <View key={i} style={{ borderLeftWidth: 2, borderLeftColor: colors.line, paddingLeft: 12 }}>
            <Text style={styles.text}>{line.title}</Text>
            <Text style={styles.muted}>{[day(h.at, t), line.detail].filter(Boolean).join(', ')}</Text>
          </View>
        );
      })}
    </Section>
  );
}
