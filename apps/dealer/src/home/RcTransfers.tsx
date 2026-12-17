import type { RtoTransferView } from '@trust-drive/contracts';
import { day } from '@trust-drive/partners-kit/format';
import { dayTyped } from '@trust-drive/partners-kit/typed-day';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { api, list } from '../shared/api';
import { useLang } from '../shared/i18n';
import { PhotoSlot, type Uploaded } from '../signup/PhotoSlot';
import { Banner, Button, Card, colors, Field, Input, styles } from '../shared/ui';

/** RC transfers for the dealer's cars; when the dealer files one, the new RC is sent from here. */
export function RcTransfers() {
  const { t } = useLang();
  const [rows, setRows] = useState<RtoTransferView[]>([]);
  useEffect(() => void list<RtoTransferView>('/me/rto-transfers').then(setRows), []);
  if (!rows.length) return null;
  return (
    <>
      <Text style={styles.h2}>{t.kit.rto.title}</Text>
      {rows.map((r) => (
        <Transfer key={r.id} r={r} onChange={(n) => setRows((cur) => cur.map((x) => (x.id === n.id ? n : x)))} />
      ))}
    </>
  );
}

function Transfer({ r, onChange }: { r: RtoTransferView; onChange: (r: RtoTransferView) => void }) {
  const { t, error } = useLang();
  const x = t.kit.rto;
  const [open, setOpen] = useState(false);
  const [rc, setRc] = useState(r.vehicle.registration ?? '');
  const [issued, setIssued] = useState('');
  const [photo, setPhoto] = useState<Uploaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const issuedOn = dayTyped(issued, new Date());
  const ours = r.responsible === 'trust_drive';
  const mineToFile = r.direction === 'incoming' && !ours && (r.status === 'documents_pending' || r.status === 'rejected');
  const explain =
    r.status === 'approved'
      ? r.direction === 'outgoing'
        ? x.noLongerYours
        : x.inYourName
      : r.direction === 'outgoing'
        ? `${x.challansWarning} ${ours ? x.weAreFiling : x.mustFileBy(r.to_name, day(r.due_at, t))}`
        : ours
          ? x.filingForYou
          : x.transferBy(day(r.due_at, t));

  async function send() {
    setBusy(true);
    setFailed(null);
    try {
      onChange((await api<{ data: RtoTransferView }>(`/me/rto-transfers/${r.id}/proof`, { method: 'POST', json: { new_rc_number: rc, rc_issued_on: issuedOn, media_id: photo!.mediaId } })).data);
      setOpen(false);
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <View>
        <Text style={styles.bold}>{r.vehicle.title}</Text>
        <Text style={styles.muted}>{[r.vehicle.registration, r.transfer_number].filter(Boolean).join(' · ')}</Text>
        <Text style={[styles.bold, { color: r.overdue || r.status === 'rejected' ? colors.red : colors.greenDark }]}>{[x.statuses[r.status], r.overdue && x.overdue].filter(Boolean).join(' · ')}</Text>
      </View>
      {r.status !== 'cancelled' && <Text style={styles.text}>{explain}</Text>}
      {r.status === 'rejected' && r.rejection_reason && <Banner tone="error">{r.rejection_reason}</Banner>}
      {mineToFile && !open && <Button label={x.sendNewRc} variant="secondary" onPress={() => setOpen(true)} />}
      {mineToFile && open && (
        <>
          <Field label={x.regNumber}>
            <Input value={rc} autoCapitalize="characters" autoCorrect={false} onChangeText={(v) => setRc(v.toUpperCase())} />
          </Field>
          <Field label={x.issuedOn} hint={t.app.dateHint}>
            <Input value={issued} keyboardType="numbers-and-punctuation" maxLength={10} placeholder="25/12/2026" onChangeText={setIssued} />
          </Field>
          <PhotoSlot label={t.won.completed.documents.rc!} guide="card" value={photo} onChange={setPhoto} allowGallery />
          {failed !== null && <Banner tone="error">{error(failed)}</Banner>}
          <Button label={x.send} disabled={busy || !photo || !issuedOn || rc.trim().length < 4} onPress={() => void send()} />
        </>
      )}
    </Card>
  );
}
