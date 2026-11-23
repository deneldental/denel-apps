import { describe, expect, it } from 'vitest'
import { FIRST_NAME_FALLBACK, firstNameOf } from './first-name'

/**
 * Batch B1, 3-17: "first name" was the first word, so `Dr. Ama Boateng` was greeted "Hi Dr." and
 * `Nana Kwame Asante` "Hi Nana". Four copies of the rule (the free-form texts, the Bulk fill, the
 * lab texts, the Holidays screen) also disagreed on a blank name: "there", "Valued Patient", or
 * the full name. One function, one rule.
 */
describe('firstNameOf', () => {
  it('is the first word of the name, whatever the spacing', () => {
    expect(firstNameOf('Ama Mensah')).toBe('Ama')
    expect(firstNameOf('  Kofi   Boateng ')).toBe('Kofi')
    expect(firstNameOf('Esi')).toBe('Esi')
    expect(firstNameOf('Ama\tMensah\nAsante')).toBe('Ama')
  })

  it('skips a title before the name', () => {
    expect(firstNameOf('Mr. John Doe')).toBe('John')
    expect(firstNameOf('Mr John Doe')).toBe('John')
    expect(firstNameOf('Mrs Akua Sarpong')).toBe('Akua')
    expect(firstNameOf('Ms. Efua Owusu')).toBe('Efua')
    expect(firstNameOf('Miss Ama Boateng')).toBe('Ama')
    expect(firstNameOf('Dr. Ama Boateng')).toBe('Ama')
    expect(firstNameOf('Dr Kofi Asante')).toBe('Kofi')
    expect(firstNameOf('Prof. Kwesi Appiah')).toBe('Kwesi')
    expect(firstNameOf('Nana Kwame Asante')).toBe('Kwame')
    expect(firstNameOf('Rev. Samuel Tetteh')).toBe('Samuel')
    expect(firstNameOf('Pastor Yaw Mensah')).toBe('Yaw')
  })

  it('knows a title whatever its capitals or punctuation', () => {
    expect(firstNameOf('DR. ama')).toBe('ama')
    expect(firstNameOf('mr, kofi')).toBe('kofi')
    expect(firstNameOf('MRS. Akua')).toBe('Akua')
  })

  it('skips more than one title', () => {
    expect(firstNameOf('Mr. Dr. John Doe')).toBe('John')
    expect(firstNameOf('Nana Dr Kofi Asante')).toBe('Kofi')
  })

  it('a name that is only a title keeps the title', () => {
    expect(firstNameOf('Dr.')).toBe('Dr.')
    expect(firstNameOf('Nana')).toBe('Nana')
    expect(firstNameOf('Mr Mrs')).toBe('Mr')
  })

  it('does not take a name that merely starts like a title for one', () => {
    expect(firstNameOf('Drew Smith')).toBe('Drew')
    expect(firstNameOf('Missy Ann')).toBe('Missy')
    expect(firstNameOf('Mister Kofi')).toBe('Mister')
    expect(firstNameOf('Profit Mensah')).toBe('Profit')
    expect(firstNameOf('Nanaba Mensah')).toBe('Nanaba')
  })

  it('a title after the first name is part of the name', () => {
    expect(firstNameOf('Ama Dr Mensah')).toBe('Ama')
  })

  it('has ONE answer for a name that is missing or blank', () => {
    expect(FIRST_NAME_FALLBACK).toBe('Valued Patient')
    for (const blank of [undefined, null, '', '   ', '\n\t']) {
      expect(firstNameOf(blank), JSON.stringify(blank)).toBe(FIRST_NAME_FALLBACK)
    }
  })
})
