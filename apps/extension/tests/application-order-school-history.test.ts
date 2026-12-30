import { describe, expect, it } from 'vitest';
import { bestSchoolOption, schoolSearchQueries } from '../lib/autofill/match';
import { classifyField } from '../lib/autofill/classify';
import { scanFields } from '../lib/autofill/scan';
import { valueFor } from '../lib/autofill/values';
import { greenhousePostingTarget, readPostingDescription } from '../lib/posting-link';
import { sampleProfile } from './helpers';

describe('school matching', () => {
  it('searches alternate punctuation and selects the exact campus', () => {
    const school = 'University of California, Santa Cruz';
    expect(schoolSearchQueries(school)).toEqual([school, 'University of California - Santa Cruz', 'University of California Santa Cruz', 'Santa Cruz']);
    expect(bestSchoolOption([school], ['University of California - Davis', 'University of California - Santa Cruz'])).toBe(1);
    expect(bestSchoolOption([school], ['University of California', 'University of California - Davis'])).toBe(-1);
    expect(bestSchoolOption([school], ['UC Santa Cruz'])).toBe(0);
    expect(bestSchoolOption([school], ['The University of California - Santa Cruz', 'UC Santa Cruz'])).toBe(-1);
  });
});

describe('current or most recent employment', () => {
  it('recognizes parenthesized wording and uses the saved previous job', () => {
    document.body.innerHTML = '<label>Who is your current (or most recent) employer?<input></label><label>What is your current (or most recent) title?<input></label>';
    expect(scanFields(document.body).map(f => {
      const c = classifyField(f, {});
      return c.kind === 'profile' ? c.key : c.kind;
    })).toEqual(['recentCompany', 'recentTitle']);
    const p = sampleProfile();
    p.currentCompany = 'Current Fictional Co';
    p.currentTitle = 'Current Role';
    p.previousCompany = 'Previous Fictional Co';
    p.previousTitle = 'Previous Role';
    expect(valueFor('recentCompany', p)).toEqual(['Previous Fictional Co']);
    expect(valueFor('recentTitle', p)).toEqual(['Previous Role']);
    expect(valueFor('currentCompany', p)).toEqual(['Current Fictional Co']);
  });
});

describe('posting descriptions', () => {
  it('extracts the board and job ID from Greenhouse application links', () => {
    expect(greenhousePostingTarget('https://job-boards.greenhouse.io/purestorage/jobs/8442717?utm_source=jackandjill'))
      .toEqual({ platform: 'greenhouse', org: 'purestorage', jobId: '8442717' });
    expect(greenhousePostingTarget('https://boards.greenhouse.io/embed/job_app?for=fictional&token=123'))
      .toEqual({ platform: 'greenhouse', org: 'fictional', jobId: '123' });
    expect(greenhousePostingTarget('https://greenhouse.io.example.org/purestorage/jobs/123')).toBeNull();
  });

  it('reads structured posting text and avoids treating the application form as a description', () => {
    const doc = new DOMParser().parseFromString('<script type="application/ld+json">{"@type":"JobPosting","description":"<p>Build fictional tools.</p>"}</script><main><form><input></form></main>', 'text/html');
    expect(readPostingDescription(doc, false)).toBe('Build fictional tools.');
    const form = new DOMParser().parseFromString('<main><form><label>First name<input></label></form></main>', 'text/html');
    expect(readPostingDescription(form, false)).toBe('');
  });
});
