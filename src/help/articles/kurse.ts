import type { HelpArticle } from '../types.js';

export const kurseArticles: HelpArticle[] = [
  {
    id: 'kurse-gruppen',
    category: 'auftraege-kalender',
    title: 'Kurse: Gruppen, Termine und Anwesenheit',
    summary: 'Gruppen anlegen, Teilnehmer anmelden und die Anwesenheit am Telefon abhaken.',
    keywords: ['kurse', 'kurs', 'unterricht', 'gruppe', 'gruppen', 'teilnehmer', 'schüler', 'anwesenheit', 'anwesenheitsliste', 'warteliste', 'ferien', 'termin fällt aus', 'musikschule', 'nachhilfe', 'yoga'],
    requires: 'courses',
    blocks: [
      { type: 'paragraph', text: 'Eine Gruppe hat einen Wochentag, eine Uhrzeit und einen Beitrag. Die Termine entstehen daraus von selbst und erscheinen auch im Kalender.' },
      {
        type: 'steps',
        items: [
          'Öffnen Sie **Kurse** und klicken Sie auf **Neu**. Legen Sie Name, Wochentag, Uhrzeit und Beitrag fest.',
          'Klicken Sie in der Gruppe auf **Anmelden**. Neue Teilnehmer legen Sie dort gleich mit an.',
          'Wählen Sie bei jedem Teilnehmer, an wen die Rechnung geht. Bei Kindern ist das meist ein Elternteil.',
          'Tippen Sie zum Abhaken auf einen Termin. **Alle übrigen da** trägt alle ohne Eintrag als anwesend ein.',
        ],
      },
      {
        type: 'list',
        items: [
          'Ist die Gruppe voll, kommen weitere Teilnehmer auf die Warteliste. Mit **Nachrücken** bekommen sie einen festen Platz.',
          'Für Ferien wählen Sie im Menü der Termine **Zeitraum ausfallen lassen**.',
          '**Liste drucken** erzeugt eine PDF mit bis zu zwölf Terminen des gewählten Monats.',
        ],
      },
      { type: 'note', tone: 'warning', text: 'Tragen Sie in Notizen keine Gesundheitsdaten ein, etwa Allergien oder Verletzungen. Dafür gelten strengere Regeln.' },
      { type: 'link', label: 'Zu den Kursen', page: 'courses' },
    ],
    related: ['kurse-beitraege', 'kurse-lastschrift'],
  },
  {
    id: 'kurse-beitraege',
    category: 'auftraege-kalender',
    title: 'Kurse: Beiträge abrechnen',
    summary: 'Einmal im Monat entstehen alle Beitragsrechnungen als Entwurf.',
    keywords: ['beitrag', 'beiträge', 'kursgebühr', 'monatsbeitrag', 'beitragslauf', 'sammelrechnung', 'geschwister', 'kurse abrechnen'],
    requires: 'courses',
    blocks: [
      {
        type: 'steps',
        items: [
          'Öffnen Sie **Kurse** und dort **Beiträge**. Wählen Sie den Monat.',
          'Prüfen Sie die Liste. Einzelne Beiträge lassen sich abwählen oder für diesen Monat ändern.',
          'Klicken Sie auf **Entwürfe erstellen**. Jeder Zahler bekommt eine Rechnung, auch für mehrere Kinder oder Gruppen.',
          'Prüfen und versenden Sie die Entwürfe unter **Rechnungen**.',
        ],
      },
      { type: 'paragraph', text: 'Der Beitrag ist der Endpreis. SoloOffice rechnet die Umsatzsteuer heraus. Gruppen mit unterschiedlicher Umsatzsteuer kommen auf getrennte Rechnungen.' },
      {
        type: 'list',
        items: [
          'Jeder Beitrag wird je Monat nur einmal berechnet, auch wenn Sie den Lauf wiederholen. Nachzügler rechnen Sie so einfach nach.',
          'Löschen Sie einen Entwurf, ist der Beitrag wieder offen.',
          'Haben Sie eine Rechnung per Gutschrift storniert, geben Sie den Beitrag mit **Freigeben** neu frei.',
          'Wer mitten im Monat beginnt, bekommt den vollen Beitrag vorgeschlagen. Ändern Sie den Betrag, wenn Sie anteilig abrechnen.',
        ],
      },
      { type: 'note', tone: 'info', text: 'Ob Ihr Unterricht steuerfrei ist, hängt unter anderem von einer Bescheinigung der Landesbehörde ab. Klären Sie das mit Ihrer Steuerberatung.' },
      { type: 'link', label: 'Zu den Beiträgen', page: 'courses/contributions' },
    ],
    related: ['kurse-gruppen', 'kurse-lastschrift'],
  },
  {
    id: 'kurse-lastschrift',
    category: 'auftraege-kalender',
    title: 'Kurse: Beiträge per Lastschrift einziehen',
    summary: 'Mandate erfassen, Lastschriftdatei für die Bank erstellen und Eingänge bestätigen.',
    keywords: ['lastschrift', 'sepa', 'einzug', 'einziehen', 'mandat', 'sepa-mandat', 'gläubiger-id', 'gläubiger-identifikationsnummer', 'rücklastschrift', 'pain.008', 'bankdatei'],
    requires: 'courses',
    blocks: [
      { type: 'paragraph', text: 'SoloOffice erstellt eine Datei, die Sie im Online-Banking hochladen. Zu Ihrer Bank besteht keine Verbindung. Den Einzug führt die Bank aus.' },
      { type: 'heading', text: 'Einmal vorbereiten' },
      {
        type: 'steps',
        items: [
          'Beantragen Sie kostenlos eine Gläubiger-ID bei der Deutschen Bundesbank und tragen Sie sie unter **Kurse**, **Lastschriften** ein.',
          'Vereinbaren Sie mit Ihrer Bank den Einzug von SEPA-Basislastschriften. Fragen Sie nach dem Format „pain.008.001.08“ und nach der Einreichungsfrist.',
          'Klicken Sie auf **Mandat erfassen** und drucken Sie das Formular. Übertragen Sie die Angaben, sobald es unterschrieben ist. Bewahren Sie das Original auf.',
        ],
      },
      { type: 'heading', text: 'Einziehen' },
      {
        type: 'steps',
        items: [
          'Setzen Sie beim Abrechnen den Haken bei **Einzug ankündigen**. Betrag, Termin und Mandatsreferenz stehen dann auf der Rechnung.',
          'Versenden Sie die Rechnungen rechtzeitig. Üblich sind 14 Tage vorher, eine kürzere Frist können Sie vereinbaren.',
          'Wählen Sie unter **Lastschriften** die Rechnungen und den Termin und klicken Sie auf **Datei erstellen**. Laden Sie die Datei im Online-Banking hoch.',
          'Ist der Sammelbetrag auf Ihrem Konto, klicken Sie auf **Eingang bestätigen**. Erst dann gelten die Rechnungen als bezahlt.',
        ],
      },
      { type: 'paragraph', text: 'Kommt ein Einzug zurück, erfassen Sie ihn mit **Rücklastschrift**. Die Rechnung ist danach wieder offen, die Gebühr Ihrer Bank wird auf Wunsch als Ausgabe gebucht.' },
      { type: 'note', tone: 'warning', text: 'Verwerfen Sie eine Datei nur, wenn Sie sie nicht bei der Bank eingereicht haben. Sonst wird doppelt eingezogen.' },
      { type: 'note', tone: 'info', text: 'IBANs werden verschlüsselt gespeichert, angezeigt werden die letzten vier Stellen. Ein Mandat erlischt, wenn es 36 Monate lang nicht genutzt wurde.' },
      { type: 'link', label: 'Zu den Lastschriften', page: 'courses/direct-debits' },
    ],
    related: ['kurse-beitraege', 'kurse-gruppen'],
  },
];
