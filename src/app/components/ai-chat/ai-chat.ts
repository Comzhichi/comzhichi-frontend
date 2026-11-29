import {
  Component, EventEmitter, Input, Output,
  inject, signal, OnDestroy, ElementRef, ViewChild, AfterViewChecked, OnInit
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { marked } from 'marked';
import { AgentService } from '../../service/agent.service';
import {
  ChatResponse, GroupSummary, ParentReport,
  SectionSummary, CourseRecommendation, EnrollResult
} from '../../model/agent.model';

interface Message {
  text: string;
  isUser: boolean;
  timestamp: Date;
  report?: ParentReport;
  groupSummary?: GroupSummary;
  sections?: SectionSummary[];
  recommendations?: CourseRecommendation[];
  enrollResult?: EnrollResult;
  suggestions?: string[];
  groupCards?: GroupCard[];
  blocks?: DataBlock[];
}

interface GroupCard {
  course: string;
  group: string;
  days: string;
  schedule: string;
  students: string[];
  vacancies?: string;
}

interface SuggestedPrompt {
  text: string;
}

interface DataBlock {
  title: string;
  headers: string[];
  rows: string[][];
}

const DATA_LABELS: Record<string, string> = {
  groupCode: 'Grupo', course: 'Curso', level: 'Nivel', language: 'Idioma', schedule: 'Horario',
  status: 'Estado', enrollmentDate: 'Fecha de matrícula', availableVacancies: 'Vacantes disponibles',
  totalVacancies: 'Vacantes totales', students: 'Alumnos', student: 'Alumno', studentName: 'Alumno',
  name: 'Nombre', relationship: 'Parentesco', specialty: 'Especialidad', active: 'Activo',
  parent: 'Familiar', date: 'Fecha', createdAt: 'Fecha', type: 'Tipo', score: 'Nota',
  feedback: 'Retroalimentación', observation: 'Observación', observations: 'Observaciones',
  message: 'Mensaje', read: 'Leída', levelResult: 'Resultado de nivel', totalAtt: 'Asistencias',
  absences: 'Inasistencias', absencePct: '% inasistencia', avgScore: 'Promedio',
  averageScore: 'Promedio', attendancePresent: 'Presentes', attendanceTotal: 'Total de asistencias',
  attendances: 'Asistencias', evaluations: 'Notas', enrollments: 'Matrículas', items: 'Detalle',
  email: 'Correo', role: 'Rol', canEnroll: 'Puede inscribir', result: 'Resultado',
  comments: 'Comentarios', child: 'Hijo', children: 'Hijos', groups: 'Grupos', vacancies: 'Vacantes',
};

const DATA_VALUES: Record<string, string> = {
  ACTIVE: 'Activa', DROPPED: 'Dada de baja', APPROVED: 'Aprobado', FAILED: 'Reprobado',
  PRESENT: 'Presente', ABSENT: 'Ausente', LATE: 'Tarde', JUSTIFIED: 'Justificada',
  PARTIAL: 'Parcial', FINAL: 'Final', TRUE: 'Sí', FALSE: 'No',
};

@Component({
  selector: 'app-ai-chat',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    MatIconModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressSpinnerModule,
  ],
  templateUrl: './ai-chat.html',
  styleUrl: './ai-chat.css',
})
export class AiChat implements OnInit, OnDestroy, AfterViewChecked {
  private agentService = inject(AgentService);

  @Input() role: 'STUDENT' | 'TEACHER' | 'COORDINATOR' | 'PARENT' = 'STUDENT';
  @Output() closed = new EventEmitter<void>();
  @ViewChild('messagesEnd') messagesEnd?: ElementRef;
  @ViewChild('historyEl') historyEl?: ElementRef<HTMLElement>;

  messages = signal<Message[]>([]);
  inputText = signal('');
  isMinimized = signal(false);
  isLoading = signal(false);
  isListening = signal(false);
  isExpanded = signal(false);

  showHistory = signal(false);
  historyMessages = signal<Message[]>([]);
  historyLoading = signal(false);
  private historyPage = 0;
  private historyHasNext = false;
  private readonly historyPageSize = 20;

  private recognition: any = null;
  private voiceStoppedByUser = false;
  private silenceTimer: ReturnType<typeof setTimeout> | null = null;

  get welcomeMessage(): string {
    const messages: Record<string, string> = {
      STUDENT: '¡Hola! Soy el agente IA de Comzhichi. Puedo ayudarte a buscar cursos, recomendarte el siguiente nivel o matricularte directamente.',
      TEACHER: '¡Hola! Bienvenido al agente IA de Comzhichi. ¿En qué puedo ayudarte hoy?',
      COORDINATOR: '¡Hola! Bienvenido al agente IA de Comzhichi. ¿En qué puedo ayudarte hoy?',
      PARENT: '¡Hola! Bienvenido al agente IA de Comzhichi. Pregúntame por el avance, asistencia o notas de tu representado.',
    };
    return messages[this.role] ?? messages['STUDENT'];
  }

  get suggestedPrompts(): SuggestedPrompt[] {
    const prompts: Record<string, SuggestedPrompt[]> = {
      STUDENT: [
        { text: '¿Qué cursos de inglés hay disponibles?' },
        { text: 'Recomiéndame el siguiente nivel según mi historial' },
        { text: 'Quiero matricularme en un curso' },
      ],
      TEACHER: [
        { text: 'Genera un resumen del desempeño de un grupo (indica el código)' },
      ],
      COORDINATOR: [
        { text: 'Indica secciones con vacantes disponibles' },
      ],
      PARENT: [
        { text: 'Genera un resumen del progreso y asistencia de mi familiar' },
      ],
    };
    return prompts[this.role] ?? prompts['STUDENT'];
  }

  get voiceSupported(): boolean {
    return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
  }

  ngOnInit(): void {
    this.loadHistory();
  }

  private loadHistory(): void {
    this.agentService.getHistory().subscribe({
      next: (res) => {
        const historyMessages = this.normalizeHistory(res)
          .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
          .slice(-5);
        this.messages.set(historyMessages);
      },
      error: () => {
        // Si falla el historial, se mantiene el chat vacío
      },
    });
  }

  toggleHistory(): void {
    if (this.showHistory()) {
      this.showHistory.set(false);
      return;
    }
    this.showHistory.set(true);
    this.historyMessages.set([]);
    this.historyHasNext = false;
    this.loadHistoryPage(0);
  }

  onHistoryScroll(el: HTMLElement): void {
    if (el.scrollTop < 40 && this.historyHasNext && !this.historyLoading()) {
      this.loadHistoryPage(this.historyPage + 1);
    }
  }

  private loadHistoryPage(page: number): void {
    if (this.historyLoading()) return;
    this.historyLoading.set(true);

    this.agentService.getHistory(page, this.historyPageSize).subscribe({
      next: (res) => {
        const chunk = this.normalizeHistory(res)
          .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        const prevHeight = this.historyEl?.nativeElement.scrollHeight ?? 0;

        this.historyMessages.update((cur) => [...chunk, ...cur]);
        this.historyPage = page;
        this.historyHasNext = !!res?.hasNext;
        this.historyLoading.set(false);

        setTimeout(() => {
          const el = this.historyEl?.nativeElement;
          if (!el) return;
          if (page === 0) {
            el.scrollTop = el.scrollHeight;
          } else {
            el.scrollTop = el.scrollHeight - prevHeight;
          }
          if (this.historyHasNext && el.scrollHeight <= el.clientHeight) {
            this.loadHistoryPage(this.historyPage + 1);
          }
        });
      },
      error: () => this.historyLoading.set(false),
    });
  }

  private normalizeHistory(res: unknown): Message[] {
    let raw: unknown[] = [];
    if (Array.isArray(res)) {
      raw = res;
    } else if (res && typeof res === 'object') {
      const r = res as Record<string, unknown>;
      if (Array.isArray(r['messages'])) raw = r['messages'] as unknown[];
      else if (Array.isArray(r['history'])) raw = r['history'] as unknown[];
      else if (Array.isArray(r['data'])) raw = r['data'] as unknown[];
      else if (Array.isArray(r['items'])) raw = r['items'] as unknown[];
    }

    return raw
      .map((item) => {
        const m = (item ?? {}) as Record<string, unknown>;
        const role = String(m['role'] ?? m['sender'] ?? m['from'] ?? '').toLowerCase();
        const content = String(m['content'] ?? m['message'] ?? m['text'] ?? '');
        const createdAt = m['createdAt'] ?? m['created_at'] ?? m['timestamp'] ?? m['date'];
        return {
          text: content,
          isUser: role === 'user',
          timestamp: createdAt ? new Date(String(createdAt)) : new Date(),
        } as Message;
      })
      .filter((m) => m.text.trim().length > 0);
  }

  ngAfterViewChecked(): void {
    this.messagesEnd?.nativeElement.scrollIntoView({ behavior: 'smooth' });
  }

  ngOnDestroy(): void {
    this.clearSilenceTimer();
    this.recognition?.abort();
  }

  toggleVoice(): void {
    if (this.isListening()) {
      this.finishVoice(true);
      return;
    }

    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) return;

    this.recognition = new SR();
    this.recognition!.lang = 'es-PE';
    this.recognition!.continuous = true;
    this.recognition!.interimResults = false;
    this.recognition!.maxAlternatives = 1;
    this.voiceStoppedByUser = false;

    this.recognition!.onresult = (event: SpeechRecognitionEvent) => {
      if (!this.isListening()) return;
      const text = Array.from(event.results).map((r) => r[0].transcript).join(' ');
      this.inputText.set(text.trim());
      this.resetSilenceTimer();
    };

    this.recognition!.onerror = (event: SpeechRecognitionErrorEvent) => {
      if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
        this.finishVoice(false);
      }
    };

    this.recognition!.onend = () => {
      if (this.isListening() && !this.voiceStoppedByUser) {
        try { this.recognition!.start(); } catch { /* ya estaba activo */ }
        return;
      }
      this.isListening.set(false);
      this.clearSilenceTimer();
    };

    this.recognition!.start();
    this.isListening.set(true);
    this.resetSilenceTimer(8000);
  }

  private resetSilenceTimer(ms = 2500): void {
    this.clearSilenceTimer();
    this.silenceTimer = setTimeout(() => this.finishVoice(true), ms);
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimer) {
      clearTimeout(this.silenceTimer);
      this.silenceTimer = null;
    }
  }

  private finishVoice(send: boolean): void {
    this.clearSilenceTimer();
    this.voiceStoppedByUser = true;
    this.isListening.set(false);
    this.recognition?.stop();
    if (send && this.inputText().trim()) {
      this.sendMessage();
    }
  }

  sendMessage(): void {
    const text = this.inputText().trim();
    if (!text || this.isLoading()) return;

    this.messages.update((msgs) => [
      ...msgs,
      { text, isUser: true, timestamp: new Date() },
    ]);
    this.inputText.set('');
    this.isLoading.set(true);

    this.agentService.chat(text).subscribe({
      next: (res: ChatResponse) => {
        const report = this.asParentReport(res?.data);
        const groupSummary = this.asGroupSummary(res?.data);
        const sections = this.asSectionList(res?.data);
        const recommendations = this.asRecommendationList(res?.data);
        const enrollResult = this.asEnrollResult(res?.data);

        const msgHasTable = /^\s*\|.*\|/m.test(res?.message ?? '');
        const msgHasList = /^\s*([-*]|\d+\.)\s+/m.test(res?.message ?? '');
        const richText = msgHasTable || msgHasList;
        const fromData = this.asTeacherGroups(res?.data);
        const hasStructured = !!(report || groupSummary || sections || recommendations || enrollResult);
        const cards = !richText && fromData ? fromData : [];
        const blocks = !richText && !hasStructured && !fromData ? this.toDataBlocks(res?.data) : undefined;

        this.messages.update((msgs) => [
          ...msgs,
          {
            text: res?.message || 'Sin respuesta del agente.',
            isUser: false,
            timestamp: new Date(),
            groupCards: cards.length ? cards : undefined,
            blocks,
            report: richText ? undefined : report ?? undefined,
            groupSummary: richText ? undefined : groupSummary ?? undefined,
            sections: richText ? undefined : sections ?? undefined,
            recommendations: richText ? undefined : recommendations ?? undefined,
            enrollResult: richText ? undefined : enrollResult ?? undefined,
            suggestions: res?.suggestions?.length ? res.suggestions : undefined,
          },
        ]);
      },
      error: () => {
        this.messages.update((msgs) => [
          ...msgs,
          {
            text: 'No se pudo obtener respuesta del agente. Inténtalo nuevamente.',
            isUser: false,
            timestamp: new Date(),
          },
        ]);
        this.isLoading.set(false);
      },
      complete: () => this.isLoading.set(false),
    });
  }

  selectPrompt(prompt: SuggestedPrompt): void {
    this.inputText.set(prompt.text);
    this.sendMessage();
  }

  toggleMinimize(): void {
    this.isMinimized.update((v) => !v);
  }

  toggleExpand(): void {
    this.isExpanded.update((v) => !v);
  }

  private asTeacherGroups(data: unknown): GroupCard[] | null {
    if (!Array.isArray(data) || data.length === 0) return null;
    const items = data as Record<string, unknown>[];
    if (!items.every((g) => g && typeof g === 'object' && 'groupCode' in g && Array.isArray(g['students']))) {
      return null;
    }
    return items.map((g) => {
      const schedule = String(g['schedule'] ?? '');
      const [days = '', time = ''] = schedule.split(' ');
      const course = String(g['course'] ?? '');
      const level = g['level'] ? ` (${g['level']})` : '';
      const vac = g['availableVacancies'] !== undefined
        ? `${g['availableVacancies']} de ${g['totalVacancies']} disponibles`
        : undefined;
      return {
        course: course + level,
        group: String(g['groupCode']),
        days: days.replace(/,/g, ', '),
        schedule: time,
        students: (g['students'] as unknown[]).map((s) => String(s)),
        vacancies: vac,
      };
    });
  }

  private toDataBlocks(data: unknown): DataBlock[] | undefined {
    if (data === null || data === undefined) return undefined;
    if (Array.isArray(data)) {
      const block = this.buildDataBlock('', data);
      return block ? [block] : undefined;
    }
    if (typeof data !== 'object') return undefined;

    const obj = data as Record<string, unknown>;
    const blocks: DataBlock[] = [];
    const scalars = Object.entries(obj).filter(([k, v]) => !this.isHiddenKey(k) && !(Array.isArray(v) || (v !== null && typeof v === 'object')));
    if (scalars.length) {
      blocks.push({
        title: 'Resumen',
        headers: ['Dato', 'Valor'],
        rows: scalars.map(([k, v]) => [this.dataLabel(k), this.formatValue(v)]),
      });
    }
    for (const [k, v] of Object.entries(obj)) {
      if (this.isHiddenKey(k) || !Array.isArray(v)) continue;
      const block = this.buildDataBlock(this.dataLabel(k), v);
      if (block) blocks.push(block);
    }
    return blocks.length ? blocks : undefined;
  }

  private buildDataBlock(title: string, items: unknown[]): DataBlock | undefined {
    if (!items.length) return undefined;
    if (items.every((i) => i === null || typeof i !== 'object')) {
      return { title, headers: ['Valor'], rows: items.map((i) => [this.formatValue(i)]) };
    }
    const objs = items.filter((i): i is Record<string, unknown> => !!i && typeof i === 'object');
    const keys = [...new Set(objs.flatMap((o) => Object.keys(o)))]
      .filter((k) => !this.isHiddenKey(k));
    return {
      title,
      headers: keys.map((k) => this.dataLabel(k)),
      rows: objs.map((o) => keys.map((k) => this.formatValue(o[k]))),
    };
  }

  private isHiddenKey(key: string): boolean {
    return key === 'id' || key === 'conversationId' || /Id$/.test(key);
  }

  private dataLabel(key: string): string {
    if (DATA_LABELS[key]) return DATA_LABELS[key];
    return key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  }

  private formatValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Sí' : 'No';
    if (Array.isArray(value)) return value.length ? value.map((v) => this.formatValue(v)).join(', ') : '—';
    const text = String(value);
    if (DATA_VALUES[text.toUpperCase()]) return DATA_VALUES[text.toUpperCase()];
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
    if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
    return text;
  }

  renderMarkdown(text: string): string {
    return marked.parse(text, { async: false }) as string;
  }

  private extractGroupCards(text: string): { cards: GroupCard[]; rest: string } | null {
    const lines = text.split('\n');
    const isRow = (l: string) => /^\s*\|/.test(l);
    const start = lines.findIndex(isRow);
    if (start < 0) return null;

    let end = start;
    while (end < lines.length && isRow(lines[end])) end++;

    const table = lines.slice(start, end);
    const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const headers = cells(table[0]).map((h) => h.toLowerCase());
    const col = (pred: (h: string) => boolean) => headers.findIndex(pred);

    const iGroup = col((h) => h.includes('grupo'));
    if (iGroup < 0) return null;
    const iCourse = col((h) => h.includes('curso'));
    const iDays = col((h) => h.startsWith('día') || h.startsWith('dia'));
    const iSchedule = col((h) => h.includes('horario'));
    const iStudents = col((h) => h.includes('estudiante') || h.includes('alumno'));

    const cards: GroupCard[] = table
      .slice(1)
      .filter((l) => !/^\s*\|?\s*:?-{3,}/.test(l))
      .map((l) => {
        const c = cells(l);
        const students = iStudents >= 0 ? (c[iStudents] ?? '') : '';
        return {
          course: iCourse >= 0 ? c[iCourse] ?? '' : '',
          group: c[iGroup] ?? '',
          days: iDays >= 0 ? c[iDays] ?? '' : '',
          schedule: iSchedule >= 0 ? c[iSchedule] ?? '' : '',
          students: students
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s && s.toLowerCase() !== 'ninguno'),
        };
      })
      .filter((g) => g.group);

    const rest = [...lines.slice(0, start), ...lines.slice(end)]
      .join('\n')
      .replace(/¿Necesitas algo más[^\n]*/i, '')
      .trim();

    return { cards, rest };
  }

  close(): void {
    this.closed.emit();
  }

  // --- type guards ---

  private asParentReport(data: unknown): ParentReport | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (typeof d['status'] !== 'string' || !Array.isArray(d['items'])) return null;
    return d as unknown as ParentReport;
  }

  private asGroupSummary(data: unknown): GroupSummary | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as Record<string, unknown>;
    if (typeof d['status'] !== 'string') return null;
    if (!('groupCode' in d) && !('totalEnrollments' in d)) return null;
    return d as unknown as GroupSummary;
  }

  private asSectionList(data: unknown): SectionSummary[] | null {
    if (!Array.isArray(data) || data.length === 0) return null;
    const first = data[0] as Record<string, unknown>;
    if (!('groupCode' in first) || !('availableVacancies' in first)) return null;
    return data as SectionSummary[];
  }

  private asRecommendationList(data: unknown): CourseRecommendation[] | null {
    if (!Array.isArray(data) || data.length === 0) return null;
    const first = data[0] as Record<string, unknown>;
    if (!('language' in first) || !('status' in first)) return null;
    return data as CourseRecommendation[];
  }

  private asEnrollResult(data: unknown): EnrollResult | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const d = data as Record<string, unknown>;
    const validStatuses = ['CONFIRMATION_REQUIRED', 'ENROLLED', 'REJECTED', 'NOT_FOUND', 'NO_VACANCIES'];
    if (typeof d['status'] !== 'string' || !validStatuses.includes(d['status'])) return null;
    return d as unknown as EnrollResult;
  }
}