// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ADAPTERS, splitTitle } from '../lib/autofill/adapters';
import { formatLocation, postingName, readJobDetails } from '../lib/job-details';

describe('posting metadata', () => {
  it.each(['Apply', 'Apply now', 'Apply for this job', 'Application', 'Location', 'Select location'])('rejects %s as a posting detail', value => {
    expect(postingName(value)).toBe('');
    expect(formatLocation(value)).toBe('');
  });
  it('keeps actual titles and locations', () => {
    expect(postingName('Applied AI Engineer')).toBe('Applied AI Engineer');
    expect(formatLocation('Austin, TX, United States')).toBe('Austin, TX');
    expect(formatLocation('Remote')).toBe('Remote');
  });
  it('uses structured posting details instead of an Apply heading', () => {
    document.title = 'Apply';
    document.body.innerHTML = `<h1>Apply</h1><script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting', title: 'Product Designer', hiringOrganization: { name: 'Northwind' },
      jobLocation: { address: { addressLocality: 'Boston', addressRegion: 'MA' } },
    })}</script>`;
    const info = ADAPTERS.other.jobInfo(document);
    expect(info.role).toBe('Product Designer');
    expect(info.company).toBe('Northwind');
    expect(readJobDetails(document, '', info.role).location).toBe('Boston, MA');
  });
  it('leaves navigation headings and locations blank when no posting is identified', () => {
    document.title = 'Apply';
    document.body.innerHTML = '<h1>Apply</h1><div class="job__location">Apply</div>';
    expect(ADAPTERS.other.jobInfo(document).role).toBe('');
    expect(readJobDetails(document, '', '', 'Apply').location).toBe('');
    expect(splitTitle('Apply | Careers').role).toBe('');
  });
  it('falls back to the posting title when the Greenhouse heading is a button label', () => {
    document.title = 'Job Application for Analyst at Contoso';
    document.body.innerHTML = '<h1 class="app-title">Apply</h1>';
    expect(ADAPTERS.greenhouse.jobInfo(document).role).toBe('Analyst');
  });
});
